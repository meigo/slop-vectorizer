import { packProject, projectFileName, type ProjectData } from './project'
import { deliverFile, errorMessage, svgFileName, writeProjectFile, writeSvgFile } from './saveFile'
import { saveToFilesAvailable } from './share'

// Handles belong to a particular document AND name. A reset also invalidates
// outstanding picker, clipboard and share completions, even after rename-back.
export class Exports {
  private generation = 0
  private share = saveToFilesAvailable()
  private svgHandle = $state.raw<FileSystemFileHandle | null>(null)
  private projectHandle = $state.raw<FileSystemFileHandle | null>(null)
  savedName = $derived(this.svgHandle?.name ?? null)
  projectSavedName = $derived(this.projectHandle?.name ?? null)
  status = $state<string | null>(null)
  retry = $state.raw<{ file: File; error: string } | null>(null)

  constructor(private report: (message: string) => void) {}
  get canSaveAs() {
    return !this.share && typeof window.showSaveFilePicker === 'function'
  }

  reset() {
    this.generation++
    this.svgHandle = this.projectHandle = null
    this.status = this.retry = null
  }

  private async run(action: string, operation: (current: () => boolean) => Promise<void>) {
    const generation = this.generation
    const current = () => generation === this.generation
    this.status = null
    try {
      await operation(current)
    } catch (e) {
      if (current()) this.report(`${action} failed: ${errorMessage(e)}`)
    }
  }

  copy(svg: string) {
    return this.run('Copy', async (current) => {
      await navigator.clipboard.writeText(svg)
      if (current()) this.status = 'Copied the SVG to the clipboard'
    })
  }

  save(data: string | ProjectData, name: string, asNew: boolean) {
    return this.run('Save', async (current) => {
      const svg = typeof data === 'string'
      const filename = svg ? svgFileName(name) : projectFileName(data.name)
      const handle = svg ? this.svgHandle : this.projectHandle
      const content = svg ? data : await packProject(data)
      if (!current()) return
      if (this.share) {
        const file = new File([content], filename, {
          type: svg ? 'image/svg+xml' : 'application/zip',
        })
        const r = await deliverFile(file)
        if (!current()) return
        if (r.kind === 'shared') this.status = `Sent ${filename} to the share sheet`
        else if (r.kind === 'downloaded') this.status = `Downloaded ${filename}`
        else if (r.kind === 'dismissed') this.status = 'Not saved — the share sheet was closed'
        else this.retry = { file, error: r.error }
        return
      }
      const r =
        typeof content === 'string'
          ? await writeSvgFile(content, filename, handle, asNew)
          : await writeProjectFile(content, filename, handle, asNew)
      if (!r || !current()) return
      if (svg) this.svgHandle = r.handle
      else this.projectHandle = r.handle
      this.status = r.handle ? `Saved ${r.name}` : `Downloaded ${r.name}`
    })
  }
}
