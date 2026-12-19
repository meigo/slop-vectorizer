/** One autosave slot in IndexedDB, holding the very zip `packProject` writes plus a thumbnail —
 *  one serializer, so the slot can never drift from the file format. The editor reports failed writes without interrupting editing. */
import type { RasterImage } from '../types'

const DB = 'slop-vectorizer'
const STORE = 'kv'
const KEY = 'autosave'

export interface AutosaveRecord {
  zip: Blob
  sourceName: string
  /** The project name; absent in slots written before projects had names. */
  name?: string
  thumb: Blob | null
  savedAt: number
}

/** What the Continue card needs — never the zip bytes, so they aren't pinned in memory for
 *  the whole tab session just to render a start-screen card. */
export type AutosaveSummary = Omit<AutosaveRecord, 'zip'>

export function summaryOf({ sourceName, name, thumb, savedAt }: AutosaveRecord): AutosaveSummary {
  return { sourceName, name, thumb, savedAt }
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function withStore<T>(
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest,
  current = () => true,
): Promise<T> {
  const db = await open()
  try {
    if (!current()) throw new Error('Superseded autosave')
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode)
      const req = fn(tx.objectStore(STORE))
      // Settle on the transaction, not the request: a put can succeed and its commit still
      // abort (QuotaExceededError), and then nothing was stored.
      tx.oncomplete = () => resolve(req.result as T)
      tx.onabort = tx.onerror = () => reject(tx.error ?? req.error)
    })
  } finally {
    db.close()
  }
}

export async function putAutosave(rec: AutosaveRecord, current?: () => boolean): Promise<boolean> {
  try {
    await withStore('readwrite', (s) => s.put(rec, KEY), current)
    return true
  } catch {
    return false
  }
}

export async function getAutosave(): Promise<AutosaveRecord | null> {
  try {
    const rec = await withStore<AutosaveRecord | undefined>('readonly', (s) => s.get(KEY))
    if (!(rec?.zip instanceof Blob) || !Number.isFinite(rec.savedAt)) return null
    return {
      ...rec,
      name: typeof rec.name === 'string' ? rec.name : undefined,
      sourceName: typeof rec.sourceName === 'string' ? rec.sourceName : '',
      thumb: rec.thumb instanceof Blob ? rec.thumb : null,
    }
  } catch {
    return null
  }
}

/** Which write is the newest: an older one that finishes late must not overwrite it. */
export class SaveGeneration {
  private n = 0
  bump(): number {
    return ++this.n
  }
  isCurrent(n: number): boolean {
    return n === this.n
  }
}

/** Sample a small grid in each thumbnail pixel, compositing onto white for JPEG.
 * Auxiliary storage stays proportional to the thumbnail, even at 4096². */
export function thumbnailPixels(image: RasterImage, max = 160): RasterImage {
  const scale = Math.min(1, max / Math.max(image.width, image.height))
  const width = Math.max(1, Math.round(image.width * scale))
  const height = Math.max(1, Math.round(image.height * scale))
  const data = new Uint8ClampedArray(width * height * 4)
  const nx = Math.min(4, Math.ceil(image.width / width))
  const ny = Math.min(4, Math.ceil(image.height / height))
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let r = 0,
        g = 0,
        b = 0
      for (let j = 0; j < ny; j++) {
        const sy = Math.floor(((y + (j + 0.5) / ny) * image.height) / height)
        for (let i = 0; i < nx; i++) {
          const sx = Math.floor(((x + (i + 0.5) / nx) * image.width) / width)
          const p = 4 * (sy * image.width + sx)
          const a = image.data[p + 3] / 255
          r += 255 + (image.data[p] - 255) * a
          g += 255 + (image.data[p + 1] - 255) * a
          b += 255 + (image.data[p + 2] - 255) * a
        }
      }
      const offset = 4 * (y * width + x)
      data[offset] = r / (nx * ny)
      data[offset + 1] = g / (nx * ny)
      data[offset + 2] = b / (nx * ny)
      data[offset + 3] = 255
    }
  return { width, height, data }
}

export async function makeThumb(image: RasterImage, max = 160): Promise<Blob | null> {
  try {
    const { width, height, data } = thumbnailPixels(image, max)
    const small = new OffscreenCanvas(width, height)
    small
      .getContext('2d')!
      .putImageData(new ImageData(data as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0)
    return await small.convertToBlob({ type: 'image/jpeg', quality: 0.7 })
  } catch {
    return null
  }
}

export function savedAtLabel(savedAt: number, now = Date.now()): string {
  const d = new Date(savedAt)
  const sameDay = new Date(now).toDateString() === d.toDateString()
  return sameDay
    ? `saved ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}`
    : `saved ${d.toLocaleDateString()}`
}
