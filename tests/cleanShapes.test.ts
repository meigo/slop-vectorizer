import { describe, it, expect } from 'vitest'
import { vectorize } from '../src/worker/pipeline'
import { DEFAULT_OPTIONS } from '../src/types'
import { renderShape, insideCircle, insideRotSquare } from './helpers/render'
import { parseSubpath } from './helpers/path'

type Inside = (x: number, y: number) => boolean

/** The traced shape's segments as cubics, one list per loop. */
function trace(inside: Inside, smoothness: number, size = 96): number[][][] {
  const { svg } = vectorize(renderShape(size, size, inside, [0, 0, 0], [255, 255, 255]), {
    ...DEFAULT_OPTIONS,
    colorCount: 2,
    transparentBg: true,
    optimize: false,
    smoothness,
  })
  return [...svg.matchAll(/ d="([^"]*)"/g)].flatMap((m) =>
    m[1].split('M').slice(1).map(parseSubpath),
  )
}
const straight = (c: number[]) => c[0] === c[2] && c[1] === c[3] && c[4] === c[6] && c[5] === c[7]
const box =
  (x0: number, y0: number, x1: number, y1: number): Inside =>
  (x, y) =>
    x >= x0 && x < x1 && y >= y0 && y < y1
/** Largest distance from a true corner to the nearest traced vertex. */
const cornerError = (segs: number[][], corners: number[][]) =>
  Math.max(...corners.map(([x, y]) => Math.min(...segs.map((c) => Math.hypot(c[0] - x, c[1] - y)))))

// Edges sit off the pixel grid on purpose: that is where the corners used to be cut.
describe.each([0, 0.5, 1])('clean shapes at smoothness %s', (smoothness) => {
  it('an L is six straight lines with its corners in place', () => {
    const inside: Inside = (x, y) =>
      box(20.375, 15.625, 36.25, 75.5)(x, y) || box(20.375, 60.25, 70.625, 75.5)(x, y)
    const [segs, ...rest] = trace(inside, smoothness)
    expect(rest).toEqual([])
    expect(segs.length).toBe(6)
    expect(segs.every(straight)).toBe(true)
    const corners = [
      [20.375, 15.625],
      [36.25, 15.625],
      [36.25, 60.25],
      [70.625, 60.25],
      [70.625, 75.5],
      [20.375, 75.5],
    ]
    expect(cornerError(segs, corners)).toBeLessThan(0.1)
  })

  it('a rotated square is four straight lines with its corners in place', () => {
    const [segs] = trace(insideRotSquare(48, 48, 26, 0.3), smoothness)
    expect(segs.length).toBe(4)
    expect(segs.every(straight)).toBe(true)
    const r = 26 * Math.SQRT2
    const corners = [1, 3, 5, 7].map((k) => {
      const a = 0.3 + (k * Math.PI) / 4
      return [48 + r * Math.cos(a), 48 + r * Math.sin(a)]
    })
    expect(cornerError(segs, corners)).toBeLessThan(0.25)
  })

  it('a D keeps its stem and corners, and its bowl stays a curve', () => {
    const inside: Inside = (x, y) =>
      box(20.4, 18.3, 45, 78.3)(x, y) || (x >= 45 && insideCircle(45, 48.3, 30)(x, y))
    const [segs] = trace(inside, smoothness)
    expect(segs.filter(straight).length).toBe(3)
    expect(segs.some((c) => !straight(c))).toBe(true)
    const corners = [
      [20.4, 18.3],
      [20.4, 78.3],
    ]
    expect(cornerError(segs, corners)).toBeLessThan(0.1)
  })

  it('a circle gets no straight facets, small or large', () => {
    for (const r of [4, 12, 30, 150]) {
      const c = r + 6.3
      const [segs] = trace(insideCircle(c, c, r), smoothness, 2 * r + 13)
      expect(segs.some(straight), `r=${r}`).toBe(false)
    }
  })

  it('a rounded corner is not sharpened', () => {
    const r = 8
    const inside: Inside = (x, y) => {
      const dx = Math.max(0, Math.abs(x - 48) - (25.4 - r)),
        dy = Math.max(0, Math.abs(y - 48) - (25.4 - r))
      return Math.hypot(dx, dy) <= r
    }
    const [segs] = trace(inside, smoothness)
    expect(segs.filter(straight).length).toBe(4)
    // the square corner lies r(√2 - 1) = 3.3 px outside the round one
    expect(Math.min(...segs.map((c) => Math.hypot(c[0] - 22.6, c[1] - 22.6)))).toBeGreaterThan(3)
  })
})

it('straight segments serialize as l when optimized', () => {
  const img = renderShape(64, 64, box(16, 16, 48, 40), [0, 0, 0], [255, 255, 255])
  const { svg } = vectorize(img, { ...DEFAULT_OPTIONS, colorCount: 2, transparentBg: true })
  expect(svg).toMatch(/ d="M[\d. ]+(l[-\d. ]+){4}z"/)
})
