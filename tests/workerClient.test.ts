import { describe, it, expect } from 'vitest'
import { VectorizerClient } from '../src/lib/workerClient'
import { DEFAULT_OPTIONS } from '../src/types'
import type { RasterImage, WorkerRequest, WorkerResponse } from '../src/types'

// Minimal stand-in for the DOM Worker used by VectorizerClient. VectorizerClient
// resolves `Worker` from the global scope at call time (inside spawn()), so
// stubbing globalThis.Worker lets us drive it without touching the client's
// public API or its internals.
class FakeWorker {
  onmessage: ((e: MessageEvent<WorkerResponse>) => void) | null = null
  onerror: ((e: { message: string }) => void) | null = null
  readonly posted: WorkerRequest[] = []
  postMessage(msg: WorkerRequest): void {
    this.posted.push(msg)
  }
  terminate(): void {}
}

const instances: FakeWorker[] = []
class TrackedFakeWorker extends FakeWorker {
  constructor() {
    super()
    instances.push(this)
  }
}
;(globalThis as unknown as { Worker: typeof TrackedFakeWorker }).Worker = TrackedFakeWorker

const image: RasterImage = { width: 1, height: 1, data: new Uint8ClampedArray(4) }

describe('VectorizerClient concurrent vectorize() calls', () => {
  it('rejects the first pending promise with "cancelled" when a second call starts before it settles, and the second call still resolves', async () => {
    instances.length = 0
    const client = new VectorizerClient()

    const p1 = client.vectorize(image, DEFAULT_OPTIONS)
    const p2 = client.vectorize(image, DEFAULT_OPTIONS)

    // Both promises must eventually settle — p1 is superseded, not orphaned.
    await expect(p1).rejects.toThrow('cancelled')

    expect(instances).toHaveLength(1) // vectorize() must not respawn the worker
    const worker = instances[0]
    expect(worker.posted.map((m) => m.type === 'vectorize' && m.jobId)).toEqual([1, 2])

    const result: WorkerResponse = {
      type: 'result',
      jobId: 2,
      result: { svg: '<svg/>', stats: { pathCount: 0, pointCount: 0, timings: {} } },
      palette: [],
    }
    worker.onmessage?.(new MessageEvent<WorkerResponse>('message', { data: result }))

    await expect(p2).resolves.toEqual({ ...result.result, palette: result.palette })
  })

  it('passes palette through to the resolved result', async () => {
    instances.length = 0
    const client = new VectorizerClient()

    const promise = client.vectorize(image, DEFAULT_OPTIONS)

    expect(instances).toHaveLength(1)
    const worker = instances[0]

    const result: WorkerResponse = {
      type: 'result',
      jobId: 1,
      result: { svg: '<svg/>', stats: { pathCount: 0, pointCount: 0, timings: {} } },
      palette: [10, 20, 30, 240, 240, 240],
    }
    worker.onmessage?.(new MessageEvent<WorkerResponse>('message', { data: result }))

    const res = await promise
    expect(res.palette).toEqual([10, 20, 30, 240, 240, 240])
  })
})

describe('VectorizerClient worker failures', () => {
  it('a worker that failed to load before the first job rejects that job with a message', async () => {
    instances.length = 0
    const client = new VectorizerClient()
    instances[0].onerror?.({ message: '' }) // the chunk 404s: an error event with no message
    await expect(client.vectorize(image, DEFAULT_OPTIONS)).rejects.toThrow(/reload/)
  })
  it('a crash during a job rejects it with a message', async () => {
    instances.length = 0
    const client = new VectorizerClient()
    const p = client.vectorize(image, DEFAULT_OPTIONS)
    instances[0].onerror?.({ message: '' })
    await expect(p).rejects.toThrow(/reload/)
  })
})

describe('VectorizerClient preprocessed bitmap', () => {
  it('a result marked preKept carries the previous preImage', async () => {
    instances.length = 0
    const client = new VectorizerClient()
    const pre: RasterImage = { width: 1, height: 1, data: new Uint8ClampedArray([1, 2, 3, 255]) }
    const base = {
      result: { svg: '<svg/>', stats: { pathCount: 0, pointCount: 0, timings: {} } },
      palette: [],
    }
    const p1 = client.vectorize(image, DEFAULT_OPTIONS)
    instances[0].onmessage?.(
      new MessageEvent<WorkerResponse>('message', {
        data: { type: 'result', jobId: 1, ...base, preImage: pre },
      }),
    )
    expect((await p1).preImage).toBe(pre)
    const p2 = client.vectorize(image, DEFAULT_OPTIONS)
    instances[0].onmessage?.(
      new MessageEvent<WorkerResponse>('message', {
        data: { type: 'result', jobId: 2, ...base, preKept: true },
      }),
    )
    expect((await p2).preImage).toBe(pre) // the same object: the panes don't redraw it
    const p3 = client.vectorize(image, DEFAULT_OPTIONS)
    instances[0].onmessage?.(
      new MessageEvent<WorkerResponse>('message', {
        data: { type: 'result', jobId: 3, ...base },
      }),
    )
    expect((await p3).preImage).toBeUndefined() // pre-effects off
  })
})

it('keeps the bitmap from a superseded job for the next cached preview', async () => {
  const client = new VectorizerClient()
  const worker = instances.at(-1)!
  const first = client.vectorize(image, DEFAULT_OPTIONS)
  const next = client.vectorize(image, DEFAULT_OPTIONS)
  await expect(first).rejects.toThrow('cancelled')
  expect(worker.posted[0].image).toBe(image)
  expect(worker.posted[1].image).toBeUndefined()
  const base = {
    type: 'result' as const,
    result: { svg: '<svg/>', stats: { pathCount: 0, pointCount: 0, timings: {} } },
    palette: [],
  }
  worker.onmessage?.(
    new MessageEvent<WorkerResponse>('message', {
      data: { ...base, jobId: 1, preImage: image },
    }),
  )
  worker.onmessage?.(
    new MessageEvent<WorkerResponse>('message', { data: { ...base, jobId: 2, preKept: true } }),
  )
  expect((await next).preImage).toBe(image)
  client.cancel()
  const retry = client.vectorize(image, DEFAULT_OPTIONS)
  expect(instances.at(-1)!.posted[0].image).toBe(image)
  client.cancel()
  await expect(retry).rejects.toThrow('cancelled')
})

it('sends the native palette once across scale changes and again after restart', async () => {
  const client = new VectorizerClient()
  const scaled = { width: 2, height: 2, data: new Uint8ClampedArray(16) }
  const first = client.vectorize(image, DEFAULT_OPTIONS, undefined, image)
  const next = client.vectorize(scaled, DEFAULT_OPTIONS, undefined, image)
  await expect(first).rejects.toThrow('cancelled')
  const worker = instances.at(-1)!
  expect(worker.posted[0].paletteImage).toBe(image)
  expect(worker.posted[1].paletteImage).toBeUndefined()
  expect(worker.posted[1].image).toBe(scaled)
  client.cancel()
  await expect(next).rejects.toThrow('cancelled')
  const retry = client.vectorize(scaled, DEFAULT_OPTIONS, undefined, image)
  expect(instances.at(-1)!.posted[0].paletteImage).toBe(image)
  client.cancel()
  await expect(retry).rejects.toThrow('cancelled')
})
