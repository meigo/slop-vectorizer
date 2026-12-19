/** The project file: a zip holding the ORIGINAL source image plus every setting needed to carry
 *  on working (spec docs/superpowers/specs/2026-09-22-projects-design.md). The same blob is what
 *  the autosave slot stores, so the slot can never drift from the file format.
 *
 *  Pure: no DOM, no storage. Everything that decides the format lives here. */
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { DEFAULT_OPTIONS, MAX_COLORS, type LocalCircle, type PipelineOptions } from '../types'
import { maxGapClosing, SCALES } from './decode'

export const PROJECT_VERSION = 2

export interface ProjectData {
  /** The original file's bytes, never re-encoded. */
  source: Blob
  sourceName: string
  /** The project name: the stem of the saved project and SVG file names. '' = untitled. */
  name: string
  scale: number
  options: PipelineOptions
}

const MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
}
const EXT_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
}

const baseName = (name: string | undefined) => (name ?? '').replace(/\.[^./\\]*$/, '').trim()

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/

/** A project file is untrusted input: keep only entries that are clean `#rrggbb` strings,
 *  since this array flows straight into an SVG `fill` attribute rendered via `{@html}`. */
function sanitizeColorOverrides(v: unknown): (string | null)[] | null {
  if (!Array.isArray(v)) return null
  return v.slice(0, MAX_COLORS).map((c) => (typeof c === 'string' && HEX_COLOR.test(c) ? c : null))
}

const NUM = (v: unknown) => typeof v === 'number' && Number.isFinite(v)

/** One circle from an untrusted file, or null. Everything that reaches the pipeline must be
 *  numbers in the right shape: a hand-edited or corrupt project must not crash a render. */
function readCircle(v: unknown, hidden: boolean): LocalCircle | null {
  if (typeof v !== 'object' || v === null) return null
  const c = v as Record<string, unknown>
  if (!NUM(c.cx) || !NUM(c.cy) || !NUM(c.inner) || !NUM(c.outer)) return null
  if (!NUM(c.blackPoint) || !NUM(c.whitePoint)) return null
  // outer >= inner > 0 (spec): a tiny positive epsilon keeps inner strictly above zero
  // rather than permitting a degenerate zero-radius circle.
  const inner = Math.max(1e-6, c.inner as number)
  return {
    cx: c.cx as number,
    cy: c.cy as number,
    inner,
    outer: Math.max(inner, c.outer as number),
    blackPoint: clamp(c.blackPoint as number, 0, 254),
    whitePoint: clamp(c.whitePoint as number, 1, 255),
    hidden: typeof c.hidden === 'boolean' ? c.hidden : hidden,
  }
}

/** The ranges the UI offers. A value of the wrong type takes the default; a number outside the
 *  range is clamped. Out-of-range values are not harmless: a huge blurRadius hangs the worker's
 *  blur loop, and a null slider value crashes the editor's `toFixed`. */
const RANGES: Partial<Record<keyof PipelineOptions, [number, number]>> = {
  smoothness: [0, 1],
  despeckleSize: [1, 64],
  blackPoint: [0, 254],
  whitePoint: [1, 255],
  blurRadius: [0, 10],
  saturation: [0, 2],
  flatten: [0, 1],
}
const FLAGS = ['mergePaths', 'transparentBg', 'optimize', 'stackedShapes', 'keepAlpha'] as const

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

function readOptions(saved: Record<string, unknown>, scale: number) {
  const out: Partial<PipelineOptions> = {}
  for (const [key, [lo, hi]] of Object.entries(RANGES) as [keyof PipelineOptions, number[]][])
    if (NUM(saved[key])) (out as Record<string, number>)[key] = clamp(saved[key] as number, lo, hi)
  for (const key of FLAGS) if (typeof saved[key] === 'boolean') out[key] = saved[key]
  const k = saved.colorCount
  if (k === 'auto' || k === 'gradient') out.colorCount = k
  else if (NUM(k)) out.colorCount = clamp(Math.round(k as number), 2, 16)
  if (NUM(saved.gapClosing))
    out.gapClosing = clamp(Math.round(saved.gapClosing as number), 0, maxGapClosing(scale))
  return out
}

// An untrusted, hand-edited project could carry an arbitrarily long circle list, which
// would make the pre stage O(pixels × circles) and hang the worker; cap it well above any
// realistic use.
export const MAX_CIRCLES = 256

/** v1 stored ONE circle (`options.localLevels`) plus the circle the UI remembered while the
 *  toggle was off (`localSaved`). A remembered-but-off circle becomes a hidden one, so opening
 *  an old project loses nothing. */
function readCircles(
  parsed: Record<string, unknown>,
  saved: Partial<PipelineOptions>,
): LocalCircle[] {
  const list = (saved as { localCircles?: unknown }).localCircles
  if (Array.isArray(list)) {
    const circles: LocalCircle[] = []
    for (const entry of list) {
      const circle = readCircle(entry, false)
      if (circle) circles.push(circle)
      if (circles.length === MAX_CIRCLES) break
    }
    return circles
  }
  const active = readCircle((saved as { localLevels?: unknown }).localLevels, false)
  if (active) return [active]
  const remembered = readCircle(parsed.localSaved, true)
  return remembered ? [remembered] : []
}

/** The project name an image file implies: its name without the extension. */
export const nameFromFile = (fileName: string) => baseName(fileName)

/** A project name made safe as a file name (as slop-paint and slop-animator): characters no file
 *  system accepts are dropped, and an empty result falls back to `vectorized`. */
export function sanitizeFilename(name: string): string {
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  const cleaned = name.replace(/[/\\:*?"<>|\u0000-\u001f]/g, '').trim()
  return cleaned || 'vectorized'
}

/** `logo` → `logo.vectorizer.zip`; distinct from the `logo.svg` the same session exports. */
export function projectFileName(name: string): string {
  return sanitizeFilename(name) + '.vectorizer.zip'
}

function sourceExt(d: ProjectData): string {
  const fromName = /\.([a-z0-9]+)$/i.exec(d.sourceName)?.[1]
  return (fromName ?? MIME_EXT[d.source.type] ?? 'bin').toLowerCase()
}

export async function packProject(d: ProjectData): Promise<Blob> {
  const project = {
    app: 'slop-vectorizer',
    version: PROJECT_VERSION,
    sourceName: d.sourceName,
    name: d.name,
    scale: d.scale,
    options: d.options,
  }
  if (d.source.size > MAX_SOURCE_SIZE) throw new Error('Project images must be 256 MiB or smaller.')
  if (d.options.localCircles.length > MAX_CIRCLES) throw new Error('Too many local circles.')
  const json = strToU8(JSON.stringify(project, null, 2))
  if (json.length > MAX_SETTINGS_SIZE) throw new Error('Project settings exceed 1 MiB.')
  const bytes = new Uint8Array(await d.source.arrayBuffer())
  const zip = zipSync({
    'project.json': json,
    // level 0: PNG/JPEG/WebP are already compressed, so deflating them only costs time.
    [`source.${sourceExt(d)}`]: [bytes, { level: 0 }],
  })
  return new Blob([zip], { type: 'application/zip' })
}

// Bound the archive before reading it, and each selected member before inflation.
const MAX_SOURCE_SIZE = 256 * 1024 * 1024
const MAX_SETTINGS_SIZE = 1024 * 1024
const MAX_ARCHIVE_SIZE = MAX_SOURCE_SIZE + MAX_SETTINGS_SIZE + 1024 * 1024

/** `logo.vectorizer.zip` → `logo`: the project name an opened project file implies. */
export const nameFromProjectFile = (fileName: string) =>
  fileName.replace(/(\.vectorizer)?\.zip$/i, '').trim()

/** `fileName` is the opened file's name ('' for the autosave slot): it names a project saved
 *  before names existed. */
export async function unpackProject(zip: Blob, fileName = ''): Promise<ProjectData> {
  if (zip.size > MAX_ARCHIVE_SIZE) throw new Error('Project archive exceeds 258 MiB.')
  let entries: Record<string, Uint8Array>
  // At most one of each: a crafted zip with many source.* (or project.json) entries would
  // otherwise inflate all of them, each up to MAX_SOURCE_SIZE, before one is picked.
  let tooLarge = false
  let haveJson = false,
    haveSource = false
  try {
    entries = unzipSync(new Uint8Array(await zip.arrayBuffer()), {
      filter: (f) => {
        const settings = f.name === 'project.json'
        if (settings ? haveJson : haveSource || !f.name.startsWith('source.')) return false
        if (settings) haveJson = true
        else haveSource = true
        const limit = settings ? MAX_SETTINGS_SIZE : MAX_SOURCE_SIZE
        if (f.originalSize > limit || (f.compression === 0 && f.size > limit)) tooLarge = true
        return !tooLarge
      },
    })
  } catch {
    throw new Error('That file is damaged or not a zip.')
  }
  if (tooLarge) throw new Error('Project exceeds the 1 MiB settings or 256 MiB image limit.')
  const json = entries['project.json']
  if (!json) throw new Error('Not a slop-vectorizer project.')
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(strFromU8(json)) as Record<string, unknown>
  } catch {
    throw new Error('The project file is damaged.')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new Error('The project file is damaged.')
  if (parsed.app !== 'slop-vectorizer') throw new Error('Not a slop-vectorizer project.')
  const version = typeof parsed.version === 'number' ? parsed.version : 0
  if (version > PROJECT_VERSION)
    throw new Error('This project was made by a newer version of slop-vectorizer.')

  const name = Object.keys(entries).find((k) => k.startsWith('source.'))
  if (!name) throw new Error('The project file has no source image.')
  const ext = name.slice('source.'.length).toLowerCase()
  // Copy into a fresh buffer: fflate hands back views into its own output.
  const source = new Blob([new Uint8Array(entries[name])], { type: EXT_MIME[ext] ?? '' })

  // Unknown keys are ignored and missing ones default, so older projects keep opening as the
  // app gains options. The project file is untrusted input, so it's validated rather than
  // trusted wholesale: a malformed `options` falls back to {}, every value is type-checked and
  // clamped to the UI's range, and colorOverrides — the one field that reaches {@html} output
  // via assembleSvg — is sanitised to clean hex colors only.
  const rawOptions = parsed.options
  const saved: Partial<PipelineOptions> =
    typeof rawOptions === 'object' && rawOptions !== null && !Array.isArray(rawOptions)
      ? (rawOptions as Partial<PipelineOptions>)
      : {}
  // Only a scale the UI offers: anything else (negative, huge) would slip past the size cap.
  const scale = SCALES.includes(parsed.scale as number) ? (parsed.scale as number) : 1
  const options: PipelineOptions = {
    ...DEFAULT_OPTIONS,
    ...readOptions(saved as Record<string, unknown>, scale),
    colorOverrides: sanitizeColorOverrides((saved as { colorOverrides?: unknown }).colorOverrides),
    localCircles: readCircles(parsed, saved),
  }
  const sourceName = typeof parsed.sourceName === 'string' ? parsed.sourceName : ''
  return {
    source,
    sourceName,
    // Projects saved before the name existed take their file's name; an old autosave, which has
    // no file name, takes its image's.
    name:
      typeof parsed.name === 'string'
        ? parsed.name
        : nameFromProjectFile(fileName) || nameFromFile(sourceName),
    scale,
    options,
  }
}
