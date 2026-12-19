import type { PipelineOptions, RasterImage } from '../../types'
import { overrideFill } from './svg'

type Linear = { kind: 'linear'; x: number; y: number; dx: number; dy: number }
type Radial = { kind: 'radial'; cx: number; cy: number; inner: number; outer: number }
export type Gradient = (Linear | Radial) & { colors: number[] }

// Tolerate rounding and dithering, but reject even a single contrasting detail.
const tolerance = 3

/** A two-color plane. The strongest channel gives the direction of change,
 * including diagonals where the extrema are in opposite corners. */
function linear({ width: w, height: h, data }: RasterImage): Gradient | null {
  const right = 4 * (w - 1),
    bottom = 4 * w * (h - 1)
  let dx = 0,
    dy = 0,
    span = 0
  for (let c = 0; c < 3; c++) {
    const x = data[right + c] - data[c],
      y = data[bottom + c] - data[c]
    const range = Math.abs(x) + Math.abs(y)
    if (range > span) {
      dx = x
      dy = y
      span = range
    }
  }
  if (span < 24) return null
  const first = (dx < 0 ? right : 0) + (dy < 0 ? bottom : 0)
  const last = bottom + right - first
  const colors = [...data.subarray(first, first + 4), ...data.subarray(last, last + 4)]
  const x = dx < 0 ? w - 0.5 : 0.5,
    y = dy < 0 ? h - 0.5 : 0.5
  const gx = dx / ((w - 1) * span),
    gy = dy / ((h - 1) * span)
  for (let row = 0, p = 0; row < h; row++) {
    const start = (0.5 - x) * gx + (row + 0.5 - y) * gy
    for (let col = 0; col < w; col++, p += 4) {
      if (data[p + 3] !== 255) return null
      const t = start + gx * col
      for (let c = 0; c < 3; c++) {
        if (Math.abs(data[p + c] - colors[c] - t * (colors[c + 4] - colors[c])) > tolerance)
          return null
      }
    }
  }
  const norm = gx * gx + gy * gy
  return { kind: 'linear', colors, x, y, dx: gx / norm, dy: gy / norm }
}

/** An isolated, single-ink fade. Alpha-weighted moments locate the center;
 * a line fitted to the partial-alpha pixels gives both ends of the fade. */
function radial({ width: w, height: h, data }: RasterImage): Gradient | null {
  let mass = 0,
    mx = 0,
    my = 0,
    solid = -1
  for (let p = 0; p < data.length; p += 4) {
    const a = data[p + 3]
    if (!a) continue
    if (a === 255) solid = p
    const i = p / 4
    mass += a
    mx += a * (i % w)
    my += a * Math.floor(i / w)
  }
  if (solid < 0) return null
  const cx = mx / mass + 0.5,
    cy = my / mass + 0.5
  const colors = [...data.subarray(solid, solid + 4)]
  const distance = (i: number) =>
    Math.sqrt(((i % w) + 0.5 - cx) ** 2 + (Math.floor(i / w) + 0.5 - cy) ** 2)
  let n = 0,
    s = 0,
    ss = 0,
    r = 0,
    sr = 0
  for (let p = 0; p < data.length; p += 4) {
    const a = data[p + 3]
    for (let c = 0; c < 3; c++) {
      if (Math.abs(data[p + c] - (colors[c] * a) / 255) > tolerance) return null
    }
    if (a === 0 || a === 255) continue
    const t = 1 - a / 255,
      d = distance(p / 4)
    n++
    s += t
    ss += t * t
    r += d
    sr += t * d
  }
  if (n < 16 || n * ss <= s * s) return null
  const width = (n * sr - s * r) / (n * ss - s * s)
  const inner = Math.max(0, (r - width * s) / n),
    outer = inner + width
  if (width < 4 || outer > Math.min(cx, cy, w - cx, h - cy) + 0.5) return null
  for (let p = 0; p < data.length; p += 4) {
    const expected = 255 * Math.max(0, Math.min(1, (outer - distance(p / 4)) / width))
    if (Math.abs(data[p + 3] - expected) > tolerance) return null
  }
  return { kind: 'radial', colors, cx, cy, inner, outer }
}

export function detectGradient(image: RasterImage): Gradient | null {
  if (image.width < 8 || image.height < 8) return null
  return image.data[3] === 255 ? linear(image) : radial(image)
}

export function gradientSvg(
  g: Gradient,
  w: number,
  h: number,
  overrides: PipelineOptions['colorOverrides'],
) {
  const color = (i: number) => overrideFill(overrides?.[i], g.colors, i)
  const f = (v: number) => Math.round(v * 10000) / 10000
  const linear = g.kind === 'linear'
  const tag = linear ? 'linearGradient' : 'radialGradient'
  const coords = linear
    ? `x1="${g.x}" y1="${g.y}" x2="${f(g.x + g.dx)}" y2="${f(g.y + g.dy)}"`
    : `cx="${f(g.cx)}" cy="${f(g.cy)}" r="${f(g.outer)}"`
  const end = linear ? `stop-color="${color(1)}"` : `stop-color="${color(0)}" stop-opacity="0"`
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}">
  <defs><${tag} id="trace-gradient" gradientUnits="userSpaceOnUse" ${coords}>
    <stop offset="${linear ? 0 : f(g.inner / g.outer)}" stop-color="${color(0)}"/>
    <stop offset="1" ${end}/>
  </${tag}></defs>
  <path fill="url(#trace-gradient)" d="M0 0H${w}V${h}H0Z"/>
</svg>\n`
}
