export type V = { x: number; y: number }

/** A straight stretch of an outline: points `from`..`to` lie on the line through `p` along `dir`. */
export interface LineRun {
  from: number
  to: number
  p: V
  dir: V // unit, from -> to
}

/** Shortest straight stretch recognised with a smooth join at either end, px. */
const MIN_LENGTH = 6
/** How far past a stretch's end the outline must have left the line, as a share of its length. */
const REACH = 0.5

const dist = (a: V, b: V) => Math.hypot(a.x - b.x, a.y - b.y)

/**
 * The straight stretches of pts[lo..hi], in order and not overlapping. `cornerLo`/`cornerHi` say
 * whether the range ends at a corner (or junction) rather than mid-outline.
 *
 * Any curve looks straight over a short enough stretch, so fitting a line within `tol` is not
 * enough: at a smooth end the outline must also leave the line much faster than a circle arc
 * bowed by `tol` over the stretch would. That keeps a large circle from breaking into facets.
 */
export function findLines(
  pts: V[],
  lo: number,
  hi: number,
  tol: number,
  cornerLo: boolean,
  cornerHi: boolean,
): LineRun[] {
  const m = hi - lo + 1
  if (m < 2) return []
  // Prefix sums, relative to the first point, make any stretch's least-squares line O(1).
  const o = pts[lo]
  const sum = new Float64Array(5 * (m + 1))
  for (let i = 0; i < m; i++) {
    const x = pts[lo + i].x - o.x,
      y = pts[lo + i].y - o.y
    const terms = [x, y, x * x, x * y, y * y]
    for (let k = 0; k < 5; k++) sum[5 * (i + 1) + k] = sum[5 * i + k] + terms[k]
  }
  const moments = (a: number, b: number) => {
    const n = b - a + 1
    const s = (k: number) => (sum[5 * (b - lo + 1) + k] - sum[5 * (a - lo) + k]) / n
    const mx = s(0),
      my = s(1)
    return { mx, my, xx: s(2) - mx * mx, xy: s(3) - mx * my, yy: s(4) - my * my }
  }
  /** RMS distance of pts[a..b] from their own least-squares line. */
  const rms = (a: number, b: number) => {
    const { xx, xy, yy } = moments(a, b)
    return Math.sqrt(Math.max(0, (xx + yy) / 2 - Math.hypot((xx - yy) / 2, xy)))
  }
  const lineOf = (a: number, b: number): LineRun => {
    const { mx, my, xx, xy, yy } = moments(a, b)
    const angle = Math.atan2(2 * xy, xx - yy) / 2
    let dir = { x: Math.cos(angle), y: Math.sin(angle) }
    if ((pts[b].x - pts[a].x) * dir.x + (pts[b].y - pts[a].y) * dir.y < 0)
      dir = { x: -dir.x, y: -dir.y }
    return { from: a, to: b, p: { x: o.x + mx, y: o.y + my }, dir }
  }
  const off = (l: LineRun, i: number) =>
    Math.abs((pts[i].x - l.p.x) * l.dir.y - (pts[i].y - l.p.y) * l.dir.x)
  const within = (l: LineRun) => {
    for (let i = l.from; i <= l.to; i++) if (off(l, i) > tol) return false
    return true
  }

  if (cornerLo && cornerHi) {
    const whole = lineOf(lo, hi)
    if (within(whole)) return [whole]
  }

  /** Whether the outline turns away from `l` past its end (`step` 1) or start (-1). */
  const leaves = (l: LineRun, length: number, step: 1 | -1): boolean => {
    const end = step > 0 ? hi : lo
    const atCorner = step > 0 ? cornerHi : cornerLo
    let i = step > 0 ? l.to : l.from
    let d = 0
    while (i !== end && d < REACH * length) {
      d += dist(pts[i], pts[i + step])
      i += step
    }
    if (atCorner && i === end && d < 2) return true
    return off(l, i) > (12 * tol * d * (d + length)) / (length * length) && d > 0
  }

  // Longest stretch from each start that stays straight; its end never moves back.
  const maxRms = tol / 2.5
  const runs: [number, number][] = []
  let b = lo
  for (let a = lo; a < hi; a++) {
    const before = b
    b = Math.max(b, a + 1)
    while (b < hi && rms(a, b + 1) <= maxRms) b++
    if ((a === lo || b > before) && dist(pts[a], pts[b]) >= MIN_LENGTH) runs.push([a, b])
  }
  runs.sort((r, s) => s[1] - s[0] - (r[1] - r[0]) || r[0] - s[0])
  const taken = new Uint8Array(m)
  const found: LineRun[] = []
  for (let [a, z] of runs) {
    while (a < z && taken[a - lo]) a++
    while (z > a && taken[z - lo]) z--
    // A run that flows into a curve holds the curve's first points, which tilt it: take the
    // line from its middle.
    const cut = Math.floor((z - a) / 5)
    const l = lineOf(cornerLo && a === lo ? a : a + cut, cornerHi && z === hi ? z : z - cut)
    while (a < z && off(l, a) > tol / 2) a++
    while (z > a && off(l, z) > tol / 2) z--
    l.from = a
    l.to = z
    const length = dist(pts[a], pts[z])
    if (length < MIN_LENGTH) continue
    if (!within(l) || !leaves(l, length, 1) || !leaves(l, length, -1)) continue
    let free = true
    for (let i = a; i <= z && free; i++) free = !taken[i - lo]
    if (!free) continue
    taken.fill(1, a - lo, z - lo + 1)
    found.push(l)
  }
  return found.sort((r, s) => r.from - s.from)
}
