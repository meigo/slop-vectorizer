import { describe, expect, it } from 'vitest'
import {
  nameFromFile,
  packProject,
  projectFileName,
  unpackProject,
  type ProjectData,
} from '../src/lib/project'
import { DEFAULT_OPTIONS } from '../src/types'
import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate'

const circle = {
  cx: 0.4,
  cy: 0.6,
  inner: 0.1,
  outer: 0.2,
  blackPoint: 30,
  whitePoint: 220,
  hidden: false,
}
const bytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4])

function data(over: Partial<ProjectData> = {}): ProjectData {
  return {
    source: new Blob([bytes], { type: 'image/png' }),
    sourceName: 'logo.png',
    name: 'Company logo',
    scale: 2,
    options: {
      ...DEFAULT_OPTIONS,
      colorCount: 5,
      colorOverrides: ['#ff0000'],
      localCircles: [circle],
    },
    ...over,
  }
}

describe('projectFileName', () => {
  it('adds .vectorizer.zip to the project name', () => {
    expect(projectFileName('logo')).toBe('logo.vectorizer.zip')
    expect(projectFileName('photo.final')).toBe('photo.final.vectorizer.zip')
    expect(projectFileName('a<b>|c')).toBe('abc.vectorizer.zip')
  })
  it('falls back when there is no usable name', () => {
    expect(projectFileName('')).toBe('vectorized.vectorizer.zip')
    expect(projectFileName('?*')).toBe('vectorized.vectorizer.zip')
  })
})

describe('nameFromFile', () => {
  it('drops the last extension', () => {
    expect(nameFromFile('photo.final.jpeg')).toBe('photo.final')
    expect(nameFromFile('scan')).toBe('scan')
    expect(nameFromFile('')).toBe('')
  })
})

describe('pack/unpack round trip', () => {
  it('restores the options, scale, circle and source bytes exactly', async () => {
    const back = await unpackProject(await packProject(data()))
    expect(back.sourceName).toBe('logo.png')
    expect(back.name).toBe('Company logo')
    expect(back.scale).toBe(2)
    expect(back.options).toEqual(data().options)
    expect(back.options.localCircles).toEqual([circle])
    expect(new Uint8Array(await back.source.arrayBuffer())).toEqual(bytes)
    expect(back.source.type).toBe('image/png')
  })

  it('names the source entry after the original extension and stores it uncompressed', async () => {
    const zip = await packProject(data())
    const entries = unzipSync(new Uint8Array(await zip.arrayBuffer()))
    expect(Object.keys(entries).sort()).toEqual(['project.json', 'source.png'])
    expect(entries['source.png']).toEqual(bytes)
  })

  it('writes the current project version', async () => {
    const zip = await packProject(data())
    const entries = unzipSync(new Uint8Array(await zip.arrayBuffer()))
    const project = JSON.parse(strFromU8(entries['project.json']))
    expect(project.version).toBe(2)
  })

  it('keeps a nameless source openable', async () => {
    const back = await unpackProject(
      await packProject(
        data({ sourceName: '', source: new Blob([bytes], { type: 'image/webp' }) }),
      ),
    )
    expect(new Uint8Array(await back.source.arrayBuffer())).toEqual(bytes)
  })
})

describe('compatibility', () => {
  const zipOf = (project: unknown) =>
    new Blob([
      zipSync({
        'project.json': strToU8(JSON.stringify(project)),
        'source.png': bytes,
      }),
    ])

  it('fills options missing from an older project from the defaults', async () => {
    const back = await unpackProject(
      zipOf({
        app: 'slop-vectorizer',
        version: 1,
        sourceName: 'old.png',
        scale: 1,
        options: { colorCount: 3 },
      }),
    )
    expect(back.options).toEqual({ ...DEFAULT_OPTIONS, colorCount: 3 })
  })

  describe('a project saved before names existed', () => {
    const old = () =>
      zipOf({ app: 'slop-vectorizer', version: 2, sourceName: 'old.png', scale: 1, options: {} })

    it('takes its file name', async () => {
      expect((await unpackProject(old(), 'Brand mark.vectorizer.zip')).name).toBe('Brand mark')
      expect((await unpackProject(old(), 'renamed.ZIP')).name).toBe('renamed')
    })
    it('takes its image name when there is no file name (the autosave slot)', async () => {
      expect((await unpackProject(old())).name).toBe('old')
      expect((await unpackProject(old(), '.vectorizer.zip')).name).toBe('old')
    })
    it('keeps a saved name over the file name', async () => {
      const back = await unpackProject(await packProject(data()), 'other.vectorizer.zip')
      expect(back.name).toBe('Company logo')
    })
  })

  it('remembers a circle saved only as the active one', async () => {
    const back = await unpackProject(
      zipOf({
        app: 'slop-vectorizer',
        version: 1,
        sourceName: 'x.png',
        scale: 1,
        options: { localCircles: [circle] },
      }),
    )
    expect(back.options.localCircles).toEqual([circle])
  })

  it('sanitises colorOverrides so only clean #rrggbb entries survive', async () => {
    const malicious = 'x"/><img src=x onerror=alert(1)><path fill="y'
    const back = await unpackProject(
      zipOf({
        app: 'slop-vectorizer',
        version: 1,
        sourceName: 'x.png',
        scale: 1,
        options: { colorOverrides: [malicious, '#00ff00', 42] },
      }),
    )
    expect(back.options.colorOverrides).toEqual([null, '#00ff00', null])
  })

  describe('untrusted option values', () => {
    const open = (options: unknown, scale: unknown = 1) =>
      unpackProject(
        zipOf({ app: 'slop-vectorizer', version: 2, sourceName: 'x.png', scale, options }),
      )

    it('replaces values of the wrong type with the defaults', async () => {
      const back = await open({
        smoothness: null,
        despeckleSize: '4',
        mergePaths: 1,
        colorCount: 'many',
        blurRadius: Infinity,
      })
      expect(back.options).toEqual(DEFAULT_OPTIONS)
    })
    it('clamps numbers into the ranges the sliders offer', async () => {
      const back = await open({
        blurRadius: 1e20,
        smoothness: -3,
        despeckleSize: 1e9,
        blackPoint: -10,
        whitePoint: 900,
        saturation: 50,
        flatten: 2,
        gapClosing: 100,
      })
      expect(back.options).toMatchObject({
        blurRadius: 10,
        smoothness: 0,
        despeckleSize: 64,
        blackPoint: 0,
        whitePoint: 255,
        saturation: 2,
        flatten: 1,
        gapClosing: 3,
      })
    })
    it('keeps the colour count a whole number from 2 to 16', async () => {
      expect((await open({ colorCount: 3.5 })).options.colorCount).toBe(4)
      expect((await open({ colorCount: 99 })).options.colorCount).toBe(16)
      expect((await open({ colorCount: 'auto' })).options.colorCount).toBe('auto')
    })
    it('caps gap closing at the saved scale', async () => {
      expect((await open({ gapClosing: 100 }, 3)).options.gapClosing).toBe(9)
    })
    it('opens an unknown scale at ×1', async () => {
      expect((await open({}, -1)).scale).toBe(1)
      expect((await open({}, 7)).scale).toBe(1)
      expect((await open({}, 0.5)).scale).toBe(0.5)
    })
  })

  it('falls back to default options when options is not a plain object', async () => {
    const back = await unpackProject(
      zipOf({
        app: 'slop-vectorizer',
        version: 1,
        sourceName: 'x.png',
        scale: 1,
        options: 'not-an-object',
      }),
    )
    expect(back.options).toEqual(DEFAULT_OPTIONS)
  })

  it('rejects a newer version, a foreign zip and damaged bytes', async () => {
    await expect(
      unpackProject(zipOf({ app: 'slop-vectorizer', version: 3, sourceName: 'x.png' })),
    ).rejects.toThrow(/newer version/i)
    await expect(unpackProject(zipOf({ app: 'something-else', version: 1 }))).rejects.toThrow(
      /not a slop-vectorizer project/i,
    )
    await expect(unpackProject(new Blob([zipSync({ 'a.txt': strToU8('hi') })]))).rejects.toThrow(
      /not a slop-vectorizer project/i,
    )
    await expect(unpackProject(new Blob([new Uint8Array([1, 2, 3, 4])]))).rejects.toThrow(
      /damaged|not a slop-vectorizer project/i,
    )
  })
})

describe('v1 migration', () => {
  const v1 = (options: Record<string, unknown>, localSaved?: unknown) =>
    new Blob([
      zipSync({
        'project.json': strToU8(
          JSON.stringify({
            app: 'slop-vectorizer',
            version: 1,
            sourceName: 'old.png',
            scale: 1,
            options,
            ...(localSaved === undefined ? {} : { localSaved }),
          }),
        ),
        'source.png': bytes,
      }),
    ])
  const old = { cx: 0.4, cy: 0.6, inner: 0.1, outer: 0.2, blackPoint: 30, whitePoint: 220 }

  it('turns a v1 circle into a one-item list', async () => {
    const back = await unpackProject(v1({ localLevels: old }))
    expect(back.options.localCircles).toEqual([{ ...old, hidden: false }])
  })

  it('keeps a v1 remembered-but-off circle as a hidden one', async () => {
    const back = await unpackProject(v1({ localLevels: null }, old))
    expect(back.options.localCircles).toEqual([{ ...old, hidden: true }])
  })

  it('a v1 project with no circle at all gets an empty list', async () => {
    const back = await unpackProject(v1({}))
    expect(back.options.localCircles).toEqual([])
  })

  it('still rejects a version newer than this build', async () => {
    await expect(
      unpackProject(
        new Blob([
          zipSync({
            'project.json': strToU8(
              JSON.stringify({ app: 'slop-vectorizer', version: 3, sourceName: 'x.png' }),
            ),
            'source.png': bytes,
          }),
        ]),
      ),
    ).rejects.toThrow(/newer version/i)
  })

  it('sanitises circles from a hand-edited file', async () => {
    const zeroInner = { ...old, inner: 0 }
    const negInner = { ...old, inner: -5 }
    const back = await unpackProject(
      v1({
        localCircles: [old, 'nope', { ...old, cx: 'x' }, zeroInner, negInner],
      } as Record<string, unknown>),
    )
    // only well-formed circles survive; the rest are dropped rather than crashing a render.
    // inner: 0 and inner: -5 are clamped to a tiny positive epsilon (spec: outer >= inner > 0).
    expect(back.options.localCircles).toEqual([
      { ...old, hidden: false },
      { ...zeroInner, inner: 1e-6, hidden: false },
      { ...negInner, inner: 1e-6, hidden: false },
    ])
  })
})

describe('circle list cap', () => {
  it('caps a hand-edited list at 256 circles', async () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ ...circle, cx: i / 300 }))
    const zip = new Blob([
      zipSync({
        'project.json': strToU8(
          JSON.stringify({
            app: 'slop-vectorizer',
            version: 2,
            sourceName: 'x.png',
            scale: 1,
            options: { localCircles: many },
          }),
        ),
        'source.png': bytes,
      }),
    ])
    const back = await unpackProject(zip)
    expect(back.options.localCircles.length).toBe(256)
    expect(back.options.localCircles).toEqual(
      many.slice(0, 256).map((c) => ({ ...c, hidden: false })),
    )
  })
})

describe('entries the unzip admits', () => {
  it('inflates only the first source entry, so extra ones cost nothing', async () => {
    const json = strToU8(
      JSON.stringify({ app: 'slop-vectorizer', version: 2, sourceName: 'x.png' }),
    )
    const zip = zipSync({
      'project.json': json,
      'source.png': [bytes, { level: 0 }],
      'source.zzz': [new Uint8Array(1000), { level: 9 }],
    })
    // corrupt the extra entry's deflate stream (block type 3 is invalid): inflating it throws
    const name = strToU8('source.zzz')
    const at = zip.findIndex((_, i) => name.every((b, k) => zip[i + k] === b))
    zip.fill(0xff, at + name.length, at + name.length + 4)
    const back = await unpackProject(new Blob([zip]))
    expect(new Uint8Array(await back.source.arrayBuffer())).toEqual(bytes)
  })
})

describe('project recovery', () => {
  it('reports null metadata as a damaged project', async () => {
    const blob = new Blob([zipSync({ 'project.json': strToU8('null'), 'source.png': bytes })])
    await expect(unpackProject(blob)).rejects.toThrow(/damaged/)
  })
  it('checks settings size on save and open', async () => {
    const name = 'x'.repeat(1024 * 1024)
    await expect(packProject(data({ name }))).rejects.toThrow(/1 MiB/)
    const blob = new Blob([
      zipSync({ 'project.json': strToU8(JSON.stringify({ name })), 'source.png': bytes }),
    ])
    await expect(unpackProject(blob)).rejects.toThrow(/1 MiB/)
  })
  it('rejects large archives before reading and large images before packing', async () => {
    class LargeBlob extends Blob {
      override get size() {
        return 259 * 1024 * 1024
      }
    }
    await expect(unpackProject(new LargeBlob())).rejects.toThrow(/258 MiB/)
    await expect(packProject(data({ source: new LargeBlob() }))).rejects.toThrow(/256 MiB/)
  })
  it('bounds local levels and palette overrides', async () => {
    const d = data()
    d.options.localCircles = [{ ...circle, blackPoint: -10, whitePoint: 999 }]
    d.options.colorOverrides = Array(100).fill('#123456')
    const restored = await unpackProject(await packProject(d))
    expect(restored.options.localCircles[0]).toMatchObject({ blackPoint: 0, whitePoint: 255 })
    expect(restored.options.colorOverrides).toHaveLength(32)
  })
})
