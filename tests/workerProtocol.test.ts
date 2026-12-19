import { expect, it, vi } from 'vitest'
import { DEFAULT_OPTIONS, type WorkerRequest, type WorkerResponse } from '../src/types'

it('reuses working pixels for edits and replaces them on a new decode', async () => {
  const messages: WorkerResponse[] = []
  const scope = {
    postMessage: (message: WorkerResponse) => messages.push(message),
    onmessage: null as null | ((event: MessageEvent<WorkerRequest>) => void),
  }
  vi.stubGlobal('self', scope)
  try {
    await import('../src/worker/vectorize.worker')
    function trace(jobId: number, size?: number) {
      const image = size
        ? { width: size, height: size, data: new Uint8ClampedArray(size * size * 4).fill(255) }
        : undefined
      scope.onmessage!(
        new MessageEvent<WorkerRequest>('message', {
          data: {
            type: 'vectorize',
            jobId,
            image,
            options: { ...DEFAULT_OPTIONS, smoothness: jobId / 10 },
          },
        }),
      )
      const response = messages.at(-1)
      if (response?.type !== 'result') throw new Error(JSON.stringify(response))
      expect(response.jobId).toBe(jobId)
      return response.result.svg
    }
    expect(trace(1, 8)).toContain('0 0 8 8')
    expect(trace(2)).toContain('0 0 8 8')
    expect(trace(3, 12)).toContain('0 0 12 12')
    expect(trace(4)).toContain('0 0 12 12')
  } finally {
    vi.unstubAllGlobals()
  }
})
