import { findLines, type LineRun, type V } from './lines'

/** A straight segment is a cubic whose handles sit on its ends; see `isLine`. */
export type Cubic = [number, number, number, number, number, number, number, number]

export const isLine = (c: Cubic): boolean =>
  c[0] === c[2] && c[1] === c[3] && c[4] === c[6] && c[5] === c[7]

const sub = (a: V, b: V): V => ({ x: a.x - b.x, y: a.y - b.y })
const add = (a: V, b: V): V => ({ x: a.x + b.x, y: a.y + b.y })
const scale = (a: V, s: number): V => ({ x: a.x * s, y: a.y * s })
const dot = (a: V, b: V) => a.x * b.x + a.y * b.y
const norm = (a: V) => Math.hypot(a.x, a.y)
const normalize = (a: V): V => {
  const l = norm(a)
  return l === 0 ? { x: 0, y: 0 } : scale(a, 1 / l)
}

const bez = (c: V[], t: number): V => {
  const u = 1 - t
  return {
    x: u ** 3 * c[0].x + 3 * u * u * t * c[1].x + 3 * u * t * t * c[2].x + t ** 3 * c[3].x,
    y: u ** 3 * c[0].y + 3 * u * u * t * c[1].y + 3 * u * t * t * c[2].y + t ** 3 * c[3].y,
  }
}

function chordLengthParams(pts: V[]): number[] {
  const u = [0]
  for (let i = 1; i < pts.length; i++) u.push(u[i - 1] + norm(sub(pts[i], pts[i - 1])))
  const total = u[u.length - 1] || 1
  return u.map((v) => v / total)
}

function generateBezier(pts: V[], u: number[], tHat1: V, tHat2: V): V[] {
  const n = pts.length
  const first = pts[0],
    last = pts[n - 1]
  let c00 = 0,
    c01 = 0,
    c11 = 0,
    x0 = 0,
    x1 = 0
  for (let i = 0; i < n; i++) {
    const t = u[i],
      v = 1 - t
    const a1 = scale(tHat1, 3 * v * v * t)
    const a2 = scale(tHat2, 3 * v * t * t)
    c00 += dot(a1, a1)
    c01 += dot(a1, a2)
    c11 += dot(a2, a2)
    const tmp = sub(
      pts[i],
      add(scale(first, v ** 3 + 3 * v * v * t), scale(last, t ** 3 + 3 * v * t * t)),
    )
    x0 += dot(a1, tmp)
    x1 += dot(a2, tmp)
  }
  const det = c00 * c11 - c01 * c01
  let alpha1 = det !== 0 ? (x0 * c11 - x1 * c01) / det : 0
  let alpha2 = det !== 0 ? (c00 * x1 - c01 * x0) / det : 0
  // Scale reference = polyline ARC length, not endpoint distance: the endpoints of
  // a closed wrapped segment coincide, which zeroed the old guard and let a
  // near-singular system emit astronomically long handles (rendered as hairline
  // spikes across the whole image). Cap both sides: tiny/negative AND huge alphas
  // fall back to the Wu/Barsky heuristic.
  let arcLen = 0
  for (let i = 1; i < n; i++) arcLen += norm(sub(pts[i], pts[i - 1]))
  const eps = 1e-6 * arcLen
  if (
    !Number.isFinite(alpha1) ||
    !Number.isFinite(alpha2) ||
    alpha1 < eps ||
    alpha2 < eps ||
    alpha1 > arcLen ||
    alpha2 > arcLen
  )
    alpha1 = alpha2 = arcLen / 3
  return [first, add(first, scale(tHat1, alpha1)), add(last, scale(tHat2, alpha2)), last]
}

function maxError(pts: V[], curve: V[], u: number[]): { err: number; split: number } {
  let err = 0,
    split = pts.length >> 1
  for (let i = 1; i < pts.length - 1; i++) {
    const d = norm(sub(bez(curve, u[i]), pts[i]))
    if (d * d > err) {
      err = d * d
      split = i
    }
  }
  return { err, split }
}

function reparameterize(pts: V[], curve: V[], u: number[]): number[] {
  // one Newton-Raphson step per point
  const d1 = [0, 1, 2].map((i) => scale(sub(curve[i + 1], curve[i]), 3))
  const d2 = [0, 1].map((i) => scale(sub(d1[i + 1], d1[i]), 2))
  const bez2 = (c: V[], t: number): V => {
    const u2 = 1 - t
    return {
      x: u2 * u2 * c[0].x + 2 * u2 * t * c[1].x + t * t * c[2].x,
      y: u2 * u2 * c[0].y + 2 * u2 * t * c[1].y + t * t * c[2].y,
    }
  }
  const bez1 = (c: V[], t: number): V => ({
    x: (1 - t) * c[0].x + t * c[1].x,
    y: (1 - t) * c[0].y + t * c[1].y,
  })
  return u.map((t, i) => {
    const q = sub(bez(curve, t), pts[i])
    const qp = bez2(d1, t),
      qpp = bez1(d2, t)
    const num = dot(q, qp)
    const den = dot(qp, qp) + dot(q, qpp)
    return den === 0 ? t : Math.max(0, Math.min(1, t - num / den))
  })
}

/**
 * Unit direction of the outline through pts[i], measured across about 2 px each way. The
 * immediate neighbours can be a fraction of a pixel apart, where 0.05 px of noise is many degrees.
 */
function tangentAt(at: (i: number) => V, i: number, maxSteps: number): V {
  let k = 1
  while (k < maxSteps && norm(sub(at(i + k), at(i - k))) < 4) k++
  return normalize(sub(at(i + k), at(i - k)))
}

function fitCubic(pts: V[], tHat1: V, tHat2: V, errSq: number, out: Cubic[]): void {
  if (pts.length === 2) {
    const d = norm(sub(pts[1], pts[0])) / 3
    const c = [pts[0], add(pts[0], scale(tHat1, d)), add(pts[1], scale(tHat2, d)), pts[1]]
    out.push([c[0].x, c[0].y, c[1].x, c[1].y, c[2].x, c[2].y, c[3].x, c[3].y])
    return
  }
  let u = chordLengthParams(pts)
  let curve = generateBezier(pts, u, tHat1, tHat2)
  let { err, split } = maxError(pts, curve, u)
  // Reparameterize even a fit within tolerance, while it helps: a closer curve for free.
  for (let i = 0; i < 4; i++) {
    const u2 = reparameterize(pts, curve, u)
    const curve2 = generateBezier(pts, u2, tHat1, tHat2)
    const e2 = maxError(pts, curve2, u2)
    if (err <= errSq && e2.err >= err) break
    u = u2
    curve = curve2
    ;({ err, split } = e2)
  }
  if (err <= errSq) {
    out.push([
      curve[0].x,
      curve[0].y,
      curve[1].x,
      curve[1].y,
      curve[2].x,
      curve[2].y,
      curve[3].x,
      curve[3].y,
    ])
    return
  }
  // split at max-error point with a centered tangent
  const steps = Math.min(split, pts.length - 1 - split)
  const centerTangent = scale(
    tangentAt((i) => pts[i], split, steps),
    -1,
  )
  fitCubic(pts.slice(0, split + 1), tHat1, centerTangent, errSq, out)
  fitCubic(pts.slice(split), scale(centerTangent, -1), tHat2, errSq, out)
}

/**
 * Reverse a fitted chain exactly: each cubic's endpoints and control points swap,
 * then the list order flips. Bit-for-bit — no arithmetic — so the two regions
 * sharing an arc emit the same curve and cannot leave a crack between them.
 */
export function reverseCubics(cubics: Cubic[]): Cubic[] {
  return cubics.map((c): Cubic => [c[6], c[7], c[4], c[5], c[2], c[3], c[0], c[1]]).reverse()
}

/** Points this close to a corner mix both of its sides' coverage, so neither side is fitted to them. */
const CORNER_BLUR = 2
/** How much of a curve next to a corner is read to carry it on to the corner, px. */
const CORNER_REACH = 7
/** A rebuilt corner's sides pass this close to the trace they replace; farther means a round one. */
const CORNER_FIT = 0.7
/** How far past the trace a corner may be carried, plus what a sharp tip loses to being thinner
 *  than a pixel near its end (TIP_LOSS / tan of half its angle). */
const CORNER_REBUILD = 0.6
const TIP_LOSS = 0.35

/** One stretch of an arc between two joints: a line, or a curve through pts[from..to]. */
interface Piece {
  from: number
  to: number
  line: LineRun | null
}
/** Where two pieces meet, with the outline's direction as it arrives and as it leaves. */
interface Joint {
  p: V
  tin: V | null
  tout: V | null
}

/** A piece carried on past its end toward a corner, as a fine polyline. */
function extend(pts: V[], piece: Piece, step: 1 | -1): V[] {
  const end = step > 0 ? piece.to : piece.from
  const stop = step > 0 ? piece.from : piece.to
  let origin = pts[end]
  let dir: V
  let bend = 0
  if (piece.line) {
    const { p, dir: d } = piece.line
    origin = add(p, scale(d, dot(sub(origin, p), d)))
    dir = scale(d, step)
  } else {
    let i = end
    while (i !== stop && norm(sub(pts[i], origin)) < CORNER_REACH) i -= step
    if (i === end) return []
    // Least-squares parabola in the frame of the chord i -> end.
    const ex = normalize(sub(origin, pts[i]))
    const ey = { x: -ex.y, y: ex.x }
    const s = [0, 0, 0, 0, 0]
    const r = [0, 0, 0]
    for (let j = i; j !== end + step; j += step) {
      const d = sub(pts[j], origin)
      const x = dot(d, ex),
        y = dot(d, ey)
      for (let k = 0; k < 5; k++) s[k] += x ** k
      for (let k = 0; k < 3; k++) r[k] += y * x ** k
    }
    const det3 = (a: number[], b: number[], c: number[]) =>
      a[0] * (b[1] * c[2] - b[2] * c[1]) -
      a[1] * (b[0] * c[2] - b[2] * c[0]) +
      a[2] * (b[0] * c[1] - b[1] * c[0])
    const c0 = [s[0], s[1], s[2]],
      c1 = [s[1], s[2], s[3]],
      c2 = [s[2], s[3], s[4]]
    const det = det3(c0, c1, c2)
    let a0 = 0,
      a1 = 0
    if (Math.abs(i - end) >= 4 && Math.abs(det) > 1e-6) {
      a0 = det3(r, c1, c2) / det
      a1 = det3(c0, r, c2) / det
      bend = det3(c0, c1, r) / det
    }
    origin = add(origin, scale(ey, a0))
    dir = add(ex, scale(ey, a1))
  }
  const across = { x: -dir.y, y: dir.x }
  const out: V[] = []
  for (let x = -2; x <= 6; x += 0.5)
    out.push(add(origin, add(scale(dir, x), scale(across, bend * x * x))))
  return out
}

const toSegment = (q: V, a: V, b: V): number => {
  const d = sub(b, a)
  const t = dot(sub(q, a), d) / (dot(d, d) || 1)
  return norm(sub(q, add(a, scale(d, Math.max(0, Math.min(1, t))))))
}

/** The corner between two pieces: where they cross when carried on, or null if not near `raw`. */
function crossing(pts: V[], a: Piece, b: Piece): Joint | null {
  const p = extend(pts, a, 1),
    q = extend(pts, b, -1)
  let best: Joint | null = null
  let bestD = Infinity
  for (let i = 0; i + 1 < p.length; i++)
    for (let j = 0; j + 1 < q.length; j++) {
      const r = sub(p[i + 1], p[i]),
        s = sub(q[j + 1], q[j]),
        w = sub(q[j], p[i])
      const den = r.x * s.y - r.y * s.x
      if (Math.abs(den) < 1e-9) continue
      const t = (w.x * s.y - w.y * s.x) / den,
        u = (w.x * r.y - w.y * r.x) / den
      if (t < 0 || t > 1 || u < 0 || u > 1) continue
      const at = add(p[i], scale(r, t))
      let near = Infinity,
        fit = 0
      for (let k = a.to; k <= b.from; k++) {
        near = Math.min(near, norm(sub(pts[k], at)))
        const side = Math.min(toSegment(pts[k], pts[a.to], at), toSegment(pts[k], at, pts[b.from]))
        fit = Math.max(fit, side)
      }
      const tin = normalize(r),
        tout = scale(normalize(s), -1)
      const half = Math.acos(Math.max(-1, Math.min(1, -dot(tin, tout)))) / 2
      const reach = CORNER_REBUILD + TIP_LOSS / Math.tan(Math.max(half, 0.1))
      if (near < bestD && near <= reach && fit <= CORNER_FIT) {
        bestD = near
        best = { p: at, tin, tout }
      }
    }
  return best
}

/** Split pts[i0..i1], which runs between two corners (or ends), into lines and curves. */
function splitSpan(pts: V[], i0: number, i1: number, tol: number, corner: boolean): Piece[] {
  let from = i0,
    to = i1
  if (corner) {
    // Leave out what the corners blurred, but no more than half of a short side.
    const blur = Math.min(CORNER_BLUR, norm(sub(pts[i1], pts[i0])) / 4)
    while (from + 1 < to && norm(sub(pts[from], pts[i0])) < blur) from++
    while (to - 1 > from && norm(sub(pts[to], pts[i1])) < blur) to--
  }
  if (to - from < 2) {
    // A side of a couple of pixels: the chord between its corners, through its middle.
    const mid = scale(add(pts[from], pts[to]), 0.5)
    const dir = normalize(sub(pts[i1], pts[i0]))
    let bow = 0
    for (let i = i0; i <= i1; i++) bow = Math.max(bow, toSegment(pts[i], pts[i0], pts[i1]))
    if (bow <= CORNER_FIT) return [{ from, to, line: { from, to, p: mid, dir } }]
  }
  const pieces: Piece[] = []
  let at = from
  for (const line of findLines(pts, from, to, tol, corner, corner)) {
    if (line.from > at) pieces.push({ from: at, to: line.from, line: null })
    pieces.push({ from: line.from, to: line.to, line })
    at = line.to
  }
  if (at < to) pieces.push({ from: at, to, line: null })
  return pieces
}

/**
 * Fit one boundary arc once, in its stored direction, as straight lines and cubics. Corners are
 * rebuilt where the sides meeting there cross: the trace itself cuts them, since a corner pixel
 * is only partly covered by either side. An open arc's ends are junctions (three or more regions
 * meet there) and stay exactly on the shared vertices.
 */
export function fitArc(
  points: Float64Array,
  corners: number[],
  closed: boolean,
  maxErrorPx: number,
): Cubic[] {
  const n = points.length / 2
  const p = (i: number): V => ({ x: points[2 * (i % n)], y: points[2 * (i % n) + 1] })
  const lineTol = 0.15 + 0.1 * maxErrorPx
  const smooth = closed && corners.length === 0
  // A loop is walked from a corner, or from its most bent point when it has none, so that no
  // line is cut in two. It is laid out twice: its last piece runs on into its first.
  const start = !closed ? 0 : smooth ? mostBent(p, n) : corners[0]
  const last = closed ? n : n - 1
  const pts: V[] = []
  for (let i = 0; i <= (closed ? 2 * n : last); i++) pts.push(p(start + i))
  const breaks = closed
    ? [...(smooth ? [0] : corners.map((c) => c - start)), last]
    : [0, ...corners.filter((c) => c > 0 && c < last), last]

  // Each piece, and whether a corner follows it (the end of an open arc counts as one).
  let pieces: (Piece & { corner: boolean })[] = []
  for (let b = 0; b + 1 < breaks.length; b++) {
    const span = splitSpan(pts, breaks[b], breaks[b + 1], lineTol, !smooth)
    span.forEach((q, i) => pieces.push({ ...q, corner: !smooth && i === span.length - 1 }))
  }
  if (smooth) {
    // Start at the first line instead, which makes one curve of the two halves around the seam.
    const k = pieces.findIndex((q) => q.line)
    if (k < 0) return fitLoop(points, maxErrorPx)
    const head = pieces.slice(0, k).map((q) => ({ ...q, from: q.from + n, to: q.to + n }))
    pieces = pieces.slice(k)
    const tail = pieces[pieces.length - 1]
    if (head.length && !tail.line) tail.to = head[0].to
    else pieces.push(...head)
  }
  /** The piece after pieces[i], its indices following on from it across a loop's seam. */
  const after = (i: number): Piece | null => {
    if (i + 1 < pieces.length) return pieces[i + 1]
    const q = pieces[0]
    return closed ? { from: q.from + n, to: q.to + n, line: q.line } : null
  }
  // Two lines with next to nothing between them meet in a corner too shallow to be detected.
  for (let i = 1; i < pieces.length; i++) {
    const a = pieces[i - 1],
      gap = pieces[i],
      b = after(i)
    if (gap.line || !a.line || !b?.line || a.corner || gap.corner) continue
    if (norm(sub(pts[gap.to], pts[gap.from])) > 3 * CORNER_BLUR || !crossing(pts, a, b)) continue
    a.corner = true
    pieces.splice(i, 1)
  }

  // Joints between the pieces. A corner whose sides don't cross near the trace is round (or the
  // end of a stroke too thin to have two): a curve through the trace takes its place.
  const onLine = (l: LineRun, q: V) => add(l.p, scale(l.dir, dot(sub(q, l.p), l.dir)))
  const smoothEnd = (q: Piece, step: 1 | -1): Joint => {
    const at = pts[step > 0 ? q.to : q.from]
    if (q.line) return { p: onLine(q.line, at), tin: q.line.dir, tout: q.line.dir }
    const e = extend(pts, q, step)
    const t = e.length ? scale(normalize(sub(e[5], e[3])), step) : null
    return { p: at, tin: t, tout: t }
  }
  const pinned = (i: number): Joint => ({ p: pts[i], tin: null, tout: null })
  const chain: { piece: Piece; end: Joint }[] = []
  pieces.forEach((a, i) => {
    const b = after(i)
    if (!b) chain.push({ piece: a, end: pinned(last) })
    else if (!a.corner) chain.push({ piece: a, end: a.line ? smoothEnd(a, 1) : smoothEnd(b, -1) })
    else {
      const hit = crossing(pts, a, b)
      if (hit) chain.push({ piece: a, end: hit })
      else
        chain.push(
          { piece: a, end: smoothEnd(a, 1) },
          { piece: { from: a.to, to: b.from, line: null }, end: smoothEnd(b, -1) },
        )
    }
  })

  const errSq = maxErrorPx * maxErrorPx
  const out: Cubic[] = []
  let a = closed ? chain[chain.length - 1].end : pinned(0)
  for (const { piece, end: b } of chain) {
    if (piece.line) out.push([a.p.x, a.p.y, a.p.x, a.p.y, b.p.x, b.p.y, b.p.x, b.p.y])
    else {
      const seg = [a.p]
      for (let k = piece.from; k <= piece.to; k++)
        if (norm(sub(pts[k], a.p)) > 0.5 && norm(sub(pts[k], b.p)) > 0.5) seg.push(pts[k])
      seg.push(b.p)
      const toward = (from: number, step: 1 | -1) => {
        let k = from + step
        while (seg[k + step] && norm(sub(seg[k], seg[from])) < 2) k += step
        return normalize(sub(seg[k], seg[from]))
      }
      const tHat1 = a.tout ?? toward(0, 1)
      const tHat2 = b.tin ? scale(b.tin, -1) : toward(seg.length - 1, -1)
      fitCubic(seg, tHat1, tHat2, errSq, out)
    }
    a = b
  }
  return out
}

/** Index where a closed outline turns most, over about 4 points each way. */
function mostBent(p: (i: number) => V, n: number): number {
  const k = Math.max(1, Math.min(4, n >> 2))
  let best = 0,
    bestTurn = Infinity
  for (let i = 0; i < n; i++) {
    const turn = dot(normalize(sub(p(i + n), p(i + n - k))), normalize(sub(p(i + k), p(i + n))))
    if (turn < bestTurn) {
      bestTurn = turn
      best = i
    }
  }
  return best
}

/** Fit a closed loop with no corners and no straight stretches. */
export function fitLoop(loop: Float64Array, maxErrorPx: number): Cubic[] {
  const n = loop.length / 2
  const p = (i: number): V => ({
    x: loop[2 * (((i % n) + n) % n)],
    y: loop[2 * (((i % n) + n) % n) + 1],
  })
  // Split at two artificial breaks (index 0 and the point farthest from it) instead of
  // one wrapped segment whose endpoints coincide — the coincident-endpoint fit is the
  // degenerate case behind control-point blowup spikes. Central tangents keep the seams G1.
  let far = 0
  let fd = -1
  for (let i = 1; i < n; i++) {
    const dx = p(i).x - p(0).x
    const dy = p(i).y - p(0).y
    const d = dx * dx + dy * dy
    if (d > fd) {
      fd = d
      far = i
    }
  }
  const breaks = far > 0 ? [0, far] : [0]
  const errSq = maxErrorPx * maxErrorPx
  const out: Cubic[] = []
  for (let b = 0; b < breaks.length; b++) {
    const i0 = breaks[b],
      i1 = breaks[(b + 1) % breaks.length]
    const len = (i1 - i0 + n) % n || n
    const seg: V[] = []
    for (let i = 0; i <= len; i++) seg.push(p(i0 + i))
    const steps = Math.max(1, n >> 3)
    fitCubic(seg, tangentAt(p, i0, steps), scale(tangentAt(p, i1, steps), -1), errSq, out)
  }
  return out
}
