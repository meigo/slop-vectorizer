# slop-vectorizer

Client-side image vectorizer with sub-pixel edge recovery, inspired by [Vector Magic](https://vectormagic.com/)'s inverse-rendering approach. Drop a logo, sketch, or flat-art image — get a clean SVG whose curves land where the artwork's edges actually are, not on the pixel grid.

**Adjust the levels where the drawing needs it.** Drop soft-edged circles on a face, a hand, a dark corner of the paper — each with its own black and white point — and the trace re-runs live.

**Live: <https://meigo.github.io/slop-vectorizer/>**

Everything runs in your browser. Images are never uploaded anywhere — the whole pipeline executes locally in a Web Worker. The last session (source image and settings) is stored in this browser so it can be continued, and clearing site data removes it.

![slop-vectorizer UI: a pencil drawing on the left with a local-levels circle over the face, its recoloured SVG on the right, and the controls panel showing the view toggles, palette swatches, input adjustments, the circle list and output options](docs/ui-screenshot.webp)

## How it works

Anti-aliased edge pixels aren't noise — they're measurements. A pixel that's 30% blended between two region colors tells you where the true edge crosses it. The pipeline exploits this:

1. **Pre-effects** — optional levels, illumination flattening, blur and saturation cleanup, applied before analysis; **local levels** circles then blend their own black/white points over chosen areas, so a face and a body can be read differently in one pass
2. **Palette estimation** — k-means over flat interior pixels, always from the original-scale image (scale-invariant), with auto color count or manual 2–16. With **Keep transparency** it clusters premultiplied RGBA, so a soft alpha edge posterizes into bands of see-through fill (`fill-opacity`), and each colour whose soft edge was too narrow to sample gets the bands it lacks (up to 32 entries in all); off, transparency is composited onto white. Stacked shapes is unavailable while it is on, since see-through fills would show the shapes beneath them
3. **Segmentation** — per-pixel classification, despeckling, and guarded morphological **gap closing** that reconnects dashed thin strokes over textured paper
4. **Sub-pixel boundary tracing** — region boundaries refined against the original anti-aliasing (`t = fa + fb − 0.5`, exact for any edge slope; ~0.04 px measured error)
5. **Line, corner and curve fitting** — straight stretches become true lines, sharp corners are rebuilt where their two sides cross (the pixels at a corner blur both), and the rest is fitted with piecewise cubic Béziers (Schneider), G1-continuous at smooth joints
6. **SVG assembly** — optional same-color path merging, stacked solid shapes, transparent background, and compact serialization

## Features

- **Colors → auto + gradients** — detects a single two-color linear gradient across the image. With **Keep transparency**, it also recognizes an isolated one-color circular fade with an opaque core. Edit the resulting SVG stops using the palette swatches. Artwork that does not match, including mixed shapes and gradients, falls back to auto colors. Active **Transparent bg** also uses the fallback.
- **Local levels** — up to 256 movable, soft-edged circles, each with its own black/white point, so one drawing can be read several ways at once. Stacked in painter order, so overlaps blend instead of seaming; add, select, hide or delete them from the list; drawn only over the input, never over the output, so the result stays clear
- Two synced compare views: side-by-side and overlay-split with a draggable divider, deep zoom, pinch on touch
- Editable palette: click a swatch to recolor the output; overrides survive scale and pre-effect changes
- **Unmodified** toggle to see the input before every adjustment, without touching the settings
- Decode-time rescaling ×⅓–×3 (down for smoother shapes, up to save thin strokes; gap-closing range scales with it)
- **Project files** — `name.vectorizer.zip` (the name is set in File ▸ Name, and also names the exported `name.svg`) keeps the original image and every setting (circles included); drop one on the start screen to carry on. Project limits are 256 MiB for the source, 1 MiB for settings, 258 MiB for the ZIP and 256 local circles.
- **Autosave** — Continue restores the last successful autosave. The app saves about a second after tracing finishes and tries to flush a queued save when the tab is hidden. If storage fails, a warning appears. Use File → Save project to keep a separate copy.
- **Save SVG** (⌘S, ⇧⌘S for save as) or **Copy SVG** to the clipboard; the **File menu** has New image, Paste image, Open project (⌘O) and Save project. Saving writes over the same file on desktop Chromium, goes through Save to Files on iPad, and downloads elsewhere
- Deterministic: same input + settings → byte-identical SVG

## Development

```bash
npm install
npm run dev            # local dev server
npm run test           # vitest (including pipeline ground-truth tests)
npm run check          # svelte-check + typescript (incl. tests)
npm run lint           # eslint
npm run format         # prettier
npm run build          # production build to dist/
```

The vectorization pipeline (`src/worker/pipeline/`) is pure TypeScript over typed arrays with no DOM dependencies — every stage is unit-tested in Node against analytically-known fixtures (anti-aliased circles must round-trip within 0.1 px, corners must count exactly, output must be byte-deterministic).

### Tracing benchmark

With the dev server running, open `/tools/benchmark.html` and click **Run benchmark**. The built-in images cover flat artwork, thin strokes, sharp corners, gradients and soft transparency. You can also select local images. Each result includes a side-by-side preview, median time for five fresh traces, SVG size and rendering error. Compare times on the same device and browser. The page measures the tracing pipeline without file decoding, worker messaging or display time.

Start with the default settings for thin diagonals. If a stroke still breaks up, try **Scale ×2** with **Smoothness 0**. The benchmark compares this combination to the defaults at the original display size. The extra pixels cost memory and time.

## License

[MIT](LICENSE)
