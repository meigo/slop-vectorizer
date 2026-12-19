import { describe, expect, it } from 'vitest'
import { DEFAULT_OPTIONS } from '../src/types'
import { newCache, runPipeline } from '../src/worker/pipeline/run'
import { vectorize } from '../src/worker/pipeline'
import { packProject, unpackProject } from '../src/lib/project'

const options = { ...DEFAULT_OPTIONS, colorCount: 'gradient' as const }

function ramp(dx: number, dy: number) {
  const width = 80,
    height = 48
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const t = ((dx * x) / (width - 1) + (dy * y) / (height - 1)) / (Math.abs(dx) + Math.abs(dy))
      data.set([128 + 100 * t, 128 - 60 * t, 100, 255], (y * width + x) * 4)
    }
  return { width, height, data }
}

describe('gradient detection', () => {
  it.each([
    [1, 0],
    [0, -1],
    [1, -1],
    [-2, 1],
  ])('detects an opaque plane along %i,%i', (dx, dy) => {
    const image = ramp(dx, dy)
    const result = vectorize(image, options)
    expect(result.stats.gradient).toBe('linear')
    expect(result.svg).toContain('<linearGradient')
    expect(result.svg).not.toMatch(/NaN|Infinity/)
    expect(result.svg.match(/<stop /g)).toHaveLength(2)
  })
  it('falls back to the full pipeline for a single contrasting pixel', () => {
    const image = ramp(1, 0)
    image.data.set([0, 0, 0, 255], 4 * 1234)
    expect(vectorize(image, options).svg).toEqual(vectorize(image, DEFAULT_OPTIONS).svg)
  })
  it('switches modes and recolors stops without leaking cached geometry', () => {
    const image = ramp(1, 0),
      cache = newCache()
    const base = runPipeline(cache, image, DEFAULT_OPTIONS)
    expect(base.result.svg).not.toContain('Gradient')
    const first = runPipeline(cache, image, options)
    const recolored = runPipeline(cache, image, {
      ...options,
      colorOverrides: ['#fedcba', 'invalid'],
    })
    expect(recolored.result.svg).toContain('stop-color="#fedcba"')
    expect(recolored.result.svg).not.toContain('invalid')
    expect(recolored.palette).toEqual(first.palette)
    expect(runPipeline(cache, image, { ...options, transparentBg: true }).result.svg).not.toContain(
      'Gradient',
    )
    expect(runPipeline(cache, image, options).result.svg).toBe(first.result.svg)
    expect(runPipeline(cache, image, DEFAULT_OPTIONS).result.svg).toBe(base.result.svg)
  })
  it('preserves the mode and stop colors through project serialization', async () => {
    const saved = { ...options, colorOverrides: ['#aabbcc', null] }
    const blob = await packProject({
      source: new Blob(['image']),
      sourceName: 'ramp.png',
      name: 'ramp',
      scale: 1,
      options: saved,
    })
    expect((await unpackProject(blob)).options).toEqual(saved)
  })
})
