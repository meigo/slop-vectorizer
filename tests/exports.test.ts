import { afterEach, expect, it, vi } from 'vitest'
import { Exports } from '../src/lib/exports.svelte'
import { DEFAULT_OPTIONS } from '../src/types'

afterEach(() => vi.unstubAllGlobals())

it('discards a project still being packed when the document or name changes', async () => {
  const picker = vi.fn()
  vi.stubGlobal('window', { showSaveFilePicker: picker })
  const report = vi.fn()
  const output = new Exports(report)
  const pending = output.save(
    {
      name: 'first',
      sourceName: 'first.png',
      source: new Blob(['image']),
      scale: 1,
      options: DEFAULT_OPTIONS,
    },
    'first',
    false,
  )
  output.reset()
  await pending
  expect(picker).not.toHaveBeenCalled()
  expect(report).not.toHaveBeenCalled()
})

it('a late SVG save cannot restore the old handle or status after a rename', async () => {
  const picker = vi.fn().mockResolvedValue({
    name: 'old.svg',
    createWritable: async () => ({ write: async () => {}, close: async () => {} }),
  })
  vi.stubGlobal('window', { showSaveFilePicker: picker })
  const report = vi.fn()
  const output = new Exports(report)
  const pending = output.save('<svg/>', 'old', false)
  output.reset()
  await pending
  expect(output.status).toBeNull()
  await output.save('<svg/>', 'new', false)
  expect(picker).toHaveBeenCalledTimes(2)
  expect(report).not.toHaveBeenCalled()
})
