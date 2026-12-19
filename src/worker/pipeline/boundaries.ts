import type {
  RasterImage,
  Palette,
  Segmentation,
  Boundaries,
  BoundaryArc,
  ArcRef,
  RegionArcs,
} from '../../types'
import { premultipliedPalette } from './alpha'

// Directed boundary edges on the integer lattice, region kept on the LEFT while walking.
// Vertex ids: v = y * (w+1) + x for lattice point (x, y).
//
// EMISSION ORDER (relied on by stacked output): `regions` comes out sorted by each
// region's first pixel in row-major order. The horizontal sweep below runs y outer /
// x inner and a region is first named there at its topmost row, at its leftmost x in
// that row — it cannot appear earlier as an 'above', since owning a pixel one row up
// would have named it during the previous y. That order is a valid containment order:
// if A encloses B, A owns a pixel in a row above B's first. Reordering the sweeps
// breaks stacked painting; tests/boundaries.test.ts pins it.

export function extractBoundaries(
  image: RasterImage,
  seg: Segmentation,
  palette: Palette,
): Boundaries {
  const { width: w, height: h } = image
  const { labelMap } = seg
  const lab = (x: number, y: number) =>
    x < 0 || y < 0 || x >= w || y >= h ? -1 : labelMap[y * w + x]

  // --- Sub-pixel refinement per pixel-edge ---
  // Not cached: a string-keyed map of every edge passed V8's 2^24-entry Map limit on big
  // dithered scans and was slower than recomputing. Both sides of an edge pass its pixels in
  // the same order and emit() keeps one side's points, so nothing needs the memo.
  const orig = (x: number, y: number, c: number) => image.data[(y * w + x) * 4 + c]
  // Premultiplied, like the pixels: an edge over transparency mixes linearly only in this space.
  const pm = premultipliedPalette(palette)
  /** Fraction of pixel (x,y)'s original color explained by palette color ci vs cj. */
  const coverage = (x: number, y: number, ci: number, cj: number): number => {
    let dot = 0,
      len2 = 0
    for (let d = 0; d < 4; d++) {
      const a = pm[4 * ci + d] - pm[4 * cj + d]
      dot += (orig(x, y, d) - pm[4 * cj + d]) * a
      len2 += a * a
    }
    if (len2 === 0) return 0.5
    return Math.max(0, Math.min(1, dot / len2))
  }
  /**
   * Refined midpoint of the boundary edge between 4-adjacent pixels a=(ax,ay), b=(bx,by).
   * Model: centers at t=0 (a) and t=1 (b); pixel border at t=0.5. Both pixels are read,
   * because on a slanted edge both are partially covered:
   *   t = fa + fb - 0.5
   * Axis-aligned edge inside a: fb = 0 -> t = fa - 0.5. Inside b: fa = 1 -> t = fb + 0.5.
   * For any straight edge crossing the 1x2 box of the two pixels without leaving it
   * sideways, fa + fb is exactly the edge's position along the a->b axis measured from
   * a's far border, so the formula is exact for arbitrary edge slope, not just 0/90 deg.
   */
  const refineEdge = (ax: number, ay: number, bx: number, by: number): [number, number] => {
    const mx = (ax + bx + 1) / 2,
      my = (ay + by + 1) / 2 // midpoint of the two pixel centers
    const ra = lab(ax, ay),
      rb = lab(bx, by)
    if (ra < 0 || rb < 0) return [mx, my]
    const ca = seg.regionColor[ra],
      cb = seg.regionColor[rb]
    let fa = coverage(ax, ay, ca, cb) // fraction of A-color in pixel a
    let fb = coverage(bx, by, ca, cb) // fraction of A-color in pixel b
    // A one-pixel stroke has two edges in this footprint. When ink spills into
    // the next pixel, the missing coverage in its center belongs to the opposite
    // edge. Count that spill only once, capped by the center's missing fraction.
    if (ca !== cb && fa < 1 && fb > 0) {
      const prev = lab(2 * ax - bx, 2 * ay - by)
      const next = lab(2 * bx - ax, 2 * by - ay)
      if (prev >= 0 && seg.regionColor[prev] === cb && next === rb) fa += Math.min(1 - fa, fb)
      else if (next >= 0 && seg.regionColor[next] === ca && prev === ra) fb -= Math.min(1 - fa, fb)
    }
    const t = Math.max(-0.5, Math.min(1.5, fa + fb - 0.5))
    return [mx + (bx - ax) * (t - 0.5), my + (by - ay) * (t - 0.5)]
  }

  // --- Collect directed edges per region ---
  const V = (x: number, y: number) => y * (w + 1) + x
  const perRegion = new Map<number, Map<number, number[]>>() // region -> startVertex -> endVertices
  const addEdge = (region: number, x0: number, y0: number, x1: number, y1: number) => {
    if (region < 0) return
    let m = perRegion.get(region)
    if (!m) {
      m = new Map()
      perRegion.set(region, m)
    }
    const s = V(x0, y0)
    let ends = m.get(s)
    if (!ends) {
      ends = []
      m.set(s, ends)
    }
    ends.push(V(x1, y1))
  }
  for (let y = 0; y <= h; y++) {
    for (let x = 0; x < w; x++) {
      // horizontal edges (x,y)-(x+1,y): pixels (x,y-1) above, (x,y) below
      const above = lab(x, y - 1),
        below = lab(x, y)
      if (above === below) continue
      addEdge(above, x, y, x + 1, y) // dir +x keeps 'above' on left
      addEdge(below, x + 1, y, x, y) // dir -x keeps 'below' on left
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x <= w; x++) {
      // vertical edges (x,y)-(x,y+1): pixels (x-1,y) left, (x,y) right
      const left = lab(x - 1, y),
        right = lab(x, y)
      if (left === right) continue
      addEdge(right, x, y, x, y + 1) // dir +y keeps 'right' pixel on left side of travel
      addEdge(left, x, y + 1, x, y) // dir -y keeps 'left' pixel on left side of travel
    }
  }

  // --- Chain directed edges into loops; at 4-way junctions prefer the sharpest left turn ---
  // A vertex is ambiguous only where a region touches itself diagonally. Regions are
  // 4-connected, so the two opposite quadrants of the *other* colour there belong to
  // separate regions and have no choice but to hug their own quadrant; this region must
  // therefore pass straight through the vertex, which is what preferring the left turn does.
  // Hugging instead (sharpest right) would make the two sides' outlines cross.
  //
  // Each loop is then cut at its junction vertices (where the neighbouring region
  // changes) into arcs. A junction is a property of the lattice vertex, not of the
  // region reading it: at a vertex of degree 2, or of degree 4 where two quadrants
  // share a region, every incident pass keeps the same neighbour across it; at
  // degree 3, or degree 4 with four distinct regions, every incident pass changes
  // neighbour. So both sides of a shared boundary cut it at the same vertices, the
  // arcs partition the undirected boundary edges, and an arc's minimum edge id
  // identifies it from either side.
  const arcs: BoundaryArc[] = []
  const arcByKey = new Map<number, number>() // min edge id -> arc index
  const vertX = (v: number) => v % (w + 1)
  const vertY = (v: number) => (v / (w + 1)) | 0
  const isImageCorner = (v: number) => {
    const x = vertX(v),
      y = vertY(v)
    return (x === 0 || x === w) && (y === 0 || y === h)
  }
  /** Store the arc under its identity, or reference the copy the other side stored. */
  const emit = (minEdge: number, points: Float64Array, closed: boolean): ArcRef => {
    const existing = arcByKey.get(minEdge)
    if (existing === undefined) {
      const idx = arcs.push({ points, closed }) - 1
      arcByKey.set(minEdge, idx)
      return { arc: idx, reversed: false }
    }
    if (arcs[existing].points.length !== points.length || arcs[existing].closed !== closed)
      throw new Error('boundaries: shared arc split differently by its two sides (bug)')
    return { arc: existing, reversed: true }
  }

  const results: RegionArcs[] = []
  for (const [region, edges] of perRegion) {
    const loops: ArcRef[][] = []
    for (const [start, ends] of edges) {
      while (ends.length > 0) {
        const verts: number[] = [start]
        let prev = start,
          cur = ends.pop()!
        while (cur !== start) {
          verts.push(cur)
          const outs = edges.get(cur)
          if (!outs || outs.length === 0) throw new Error('boundaries: open chain (bug)')
          let pick = 0
          if (outs.length > 1) {
            // junction: pick sharpest left turn relative to incoming direction
            const dx = (cur % (w + 1)) - (prev % (w + 1)),
              dy = ((cur / (w + 1)) | 0) - ((prev / (w + 1)) | 0)
            let bestScore = -Infinity
            outs.forEach((o, i) => {
              const ox = (o % (w + 1)) - (cur % (w + 1)),
                oy = ((o / (w + 1)) | 0) - ((cur / (w + 1)) | 0)
              const cross = dx * oy - dy * ox,
                dot = dx * ox + dy * oy
              const score = cross > 0 ? 2 : dot > 0 ? 1 : cross < 0 ? 0 : -1 // left > straight > right > back
              if (score > bestScore) {
                bestScore = score
                pick = i
              }
            })
          }
          prev = cur
          cur = outs.splice(pick, 1)[0]
        }
        // Per lattice edge of the loop: neighbouring region, undirected edge id, refined midpoint
        const m = verts.length
        const nbr = new Int32Array(m)
        const eid = new Int32Array(m)
        const mid = new Float64Array(2 * m)
        for (let i = 0; i < m; i++) {
          const a = verts[i],
            b = verts[(i + 1) % m]
          const axv = vertX(a),
            ayv = vertY(a)
          const bxv = vertX(b),
            byv = vertY(b)
          // The two pixels flanking this lattice edge:
          let p: [number, number], q: [number, number], id: number
          if (ayv === byv) {
            // horizontal edge: pixels above/below
            const ex = Math.min(axv, bxv)
            p = [ex, ayv - 1]
            q = [ex, ayv]
            id = V(ex, ayv) * 2
          } else {
            // vertical edge: pixels left/right
            const ey = Math.min(ayv, byv)
            p = [axv - 1, ey]
            q = [axv, ey]
            id = V(axv, ey) * 2 + 1
          }
          const lp = lab(...p),
            lq = lab(...q)
          nbr[i] = lp === region ? lq : lp
          eid[i] = id
          const inImg = (px: number, py: number) => px >= 0 && py >= 0 && px < w && py < h
          if (inImg(...p) && inImg(...q)) {
            const [rx, ry] = refineEdge(p[0], p[1], q[0], q[1])
            mid[2 * i] = rx
            mid[2 * i + 1] = ry
          } else {
            mid[2 * i] = (axv + bxv) / 2 // image border: keep lattice midpoint
            mid[2 * i + 1] = (ayv + byv) / 2
          }
        }
        // Cut the loop into arcs at the vertices where the neighbouring region changes, and at
        // the image's corners: there the outline turns but the neighbour (outside) does not, and
        // without a junction the corner itself was never a point, so the fit cut it diagonally
        // and left a transparent notch. Only one region traces a border edge, so this cut
        // can't split a shared arc differently on its two sides.
        const cutAt = (i: number) => nbr[i] !== nbr[(i - 1 + m) % m] || isImageCorner(verts[i])
        let startI = -1
        for (let i = 0; i < m; i++)
          if (cutAt(i)) {
            startI = i
            break
          }
        const loopRefs: ArcRef[] = []
        if (startI < 0) {
          // one neighbour all the way round: a single closed arc, no junction points
          let minE = Infinity
          for (let i = 0; i < m; i++) minE = Math.min(minE, eid[i])
          loopRefs.push(emit(minE, mid.slice(), true))
        } else {
          let i = startI
          do {
            const pts: number[] = [vertX(verts[i]), vertY(verts[i])] // start junction
            let minE = Infinity
            let j = i
            do {
              pts.push(mid[2 * j], mid[2 * j + 1])
              minE = Math.min(minE, eid[j])
              j = (j + 1) % m
            } while (!cutAt(j) && j !== startI)
            pts.push(vertX(verts[j]), vertY(verts[j])) // end junction
            loopRefs.push(emit(minE, new Float64Array(pts), false))
            i = j
          } while (i !== startI)
        }
        loops.push(loopRefs)
      }
    }
    results.push({ region, loops })
  }
  return { arcs, regions: results }
}

function reversePts(p: Float64Array): Float64Array {
  const n = p.length / 2
  const out = new Float64Array(p.length)
  for (let i = 0; i < n; i++) {
    out[2 * i] = p[2 * (n - 1 - i)]
    out[2 * i + 1] = p[2 * (n - 1 - i) + 1]
  }
  return out
}

/**
 * Reassemble one loop's raw polyline from its arcs, in this region's traversal
 * direction. Each arc contributes everything but its first point: that start junction
 * is the previous arc's end junction, and the loop's opening junction comes from the
 * last arc's end. So every junction appears exactly once and the loop has no
 * duplicated closing point.
 */
export function loopPointsOf(arcs: BoundaryArc[], loop: ArcRef[]): Float64Array {
  if (loop.length === 1 && arcs[loop[0].arc].closed) {
    const p = arcs[loop[0].arc].points
    return loop[0].reversed ? reversePts(p) : p.slice()
  }
  const out: number[] = []
  for (const ref of loop) {
    const p = arcs[ref.arc].points
    const pts = ref.reversed ? reversePts(p) : p
    for (let i = 2; i < pts.length; i += 2) out.push(pts[i], pts[i + 1])
  }
  return new Float64Array(out)
}
