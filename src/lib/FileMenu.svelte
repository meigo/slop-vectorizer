<!-- src/lib/FileMenu.svelte -->
<!-- The File ▾ menu: the one-shot commands (new, open, project saves), following the family's
     frequency split — Save SVG stays a button because it is pressed repeatedly, these are not
     (SLOP-TIMELINE-UI.md §6b). Every command lives in exactly one place; nothing here is also
     a button elsewhere. Closing is handled by a full-window backdrop BEHIND the dropdown, so a
     click on the trigger is not also "outside" (which would close and instantly reopen). -->
<script lang="ts">
  import { commandFor } from './shortcuts'
  let {
    projectSavedName,
    projectName,
    onrename,
    canSaveAs,
    mod,
    onnew,
    onpaste,
    onopen,
    onsaveproject,
  }: {
    /** The project file Save project overwrites; null = it will ask where. */
    projectSavedName: string | null
    /** Names the saved project and SVG files; '' = untitled. */
    projectName: string
    onrename: (name: string) => void
    /** Whether a separate "Save as…" means anything: only with a save picker, i.e. not iPad. */
    canSaveAs: boolean
    /** '⌘' or 'Ctrl+', for the shortcut hints. */
    mod: string
    onnew: () => void
    /** Never dimmed: an image copied in another app is invisible until the browser is asked. */
    onpaste: () => void
    onopen: () => void
    onsaveproject: (asNew: boolean) => void
  } = $props()

  let open = $state(false)
  let trigger: HTMLButtonElement
  let wrap: HTMLDivElement

  function close() {
    open = false
    trigger.focus({ preventScroll: true })
  }

  function nameKey(e: KeyboardEvent & { currentTarget: HTMLInputElement }) {
    if (e.isComposing) return
    if (e.key === 'Escape') e.currentTarget.value = projectName
    else if (e.key === 'Enter' || commandFor(e)) {
      // The window shortcut runs before a focused field normally fires change.
      onrename(e.currentTarget.value.trim())
      close()
    }
  }

  function run(fn: () => void) {
    close()
    fn()
  }
</script>

<svelte:window
  onfocusin={(e) => {
    if (open && e.target instanceof Node && !wrap.contains(e.target)) open = false
  }}
  onkeydown={(e) => {
    if (e.key === 'Escape' && open && !e.isComposing) close()
  }}
/>

<div class="wrap" bind:this={wrap}>
  <button bind:this={trigger} aria-expanded={open} onclick={() => (open = !open)}>
    File<span class="caret" aria-hidden="true">▾</span>
  </button>
  {#if open}
    <button class="backdrop" aria-label="Close menu" tabindex="-1" onclick={() => (open = false)}
    ></button>
    <div class="menu" role="group" aria-label="File commands">
      <label class="name" title="Project name — used for the saved project and SVG file names">
        Name
        <input
          type="text"
          onkeydown={nameKey}
          value={projectName}
          placeholder="vectorized"
          onchange={(e) => onrename(e.currentTarget.value.trim())}
        />
      </label>
      <div class="sep"></div>
      <button class="item" onclick={() => run(onnew)}>New image…</button>
      <button class="item" onclick={() => run(onpaste)}>Paste image</button>
      <button class="item" onclick={() => run(onopen)}>
        Open project… <span class="kbd">{mod}O</span>
      </button>
      <div class="sep"></div>
      <button
        class="item"
        title={projectSavedName
          ? `Overwrite ${projectSavedName}`
          : 'Save the image and all settings'}
        onclick={() => run(() => onsaveproject(false))}>Save project</button
      >
      {#if canSaveAs && projectSavedName}
        <button class="item" onclick={() => run(() => onsaveproject(true))}>Save project as…</button
        >
      {/if}
    </div>
  {/if}
</div>

<style>
  .wrap {
    position: relative;
  }
  .caret {
    font-size: 10px;
    opacity: 0.7;
  }
  /* Covers the window so any outside click closes; below the dropdown, above everything else. */
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 40;
    height: auto;
    padding: 0;
    border: none;
    border-radius: 0;
    background: none;
    cursor: default;
  }
  .menu {
    position: absolute;
    top: 100%;
    right: 0;
    z-index: 50;
    margin-top: 4px;
    min-width: 200px;
    width: min(260px, calc(100vw - 28px));
    max-height: calc(100dvh - 60px);
    overflow-y: auto;
    padding: 4px 0;
    border: 1px solid var(--color-line);
    border-radius: 8px;
    background: var(--color-panel);
    box-shadow: 0 10px 15px -3px rgb(0 0 0 / 0.4);
  }
  .item {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 16px;
    width: 100%;
    height: var(--ctl-h);
    padding: 0 12px;
    border: none;
    border-radius: 0;
    background: none;
    text-align: left;
  }
  .item:hover:not(:disabled) {
    background: var(--color-raised);
  }
  .name {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 12px;
  }
  .name input {
    flex: 1;
    min-width: 0;
    height: var(--ctl-h);
    padding: 0 6px;
    border: 1px solid var(--color-line);
    border-radius: 6px;
    background: var(--color-raised);
    color: var(--color-text);
    font-family: inherit;
    font-size: 12px;
  }
  /* Under 16px, iOS Safari zooms the page in on focus. */
  @media (any-pointer: coarse) {
    .name input {
      font-size: 16px;
    }
  }
  .kbd {
    color: var(--color-muted);
    font-size: 11px;
  }
  .sep {
    height: 1px;
    margin: 4px 0;
    background: var(--color-line);
  }
  @media (max-width: 680px) and (orientation: portrait), (max-width: 540px) {
    .menu {
      max-height: calc(54dvh - 60px);
    }
  }
</style>
