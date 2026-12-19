import { fileToRasterImage } from '../src/lib/decode'
import { DEFAULT_OPTIONS, type RasterImage } from '../src/types'
import { vectorize } from '../src/worker/pipeline'

function surface(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas.getContext('2d', { willReadFrequently: true })!
}

function sample(name: string, draw: (ctx: CanvasRenderingContext2D) => void, keepAlpha = false) {
  const ctx = surface(512, 256)
  if (!keepAlpha) {
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, 512, 256)
  }
  draw(ctx)
  return { name, image: ctx.getImageData(0, 0, 512, 256), keepAlpha }
}

function samples() {
  return [
    sample('Thin lines', (ctx) => {
      for (const [i, w] of [1, 1.5, 2, 3, 4].entries()) {
        ctx.lineWidth = w
        ctx.beginPath()
        ctx.moveTo(20, 25.5 + i * 46)
        ctx.lineTo(492, 48.5 + i * 46)
        ctx.stroke()
      }
    }),
    sample('Corners', (ctx) => {
      ctx.fillStyle = '#175acf'
      ctx.fill(new Path2D('M20 220L95 20L170 220L95 160Z M210 24H490V220H420V90H210Z'))
    }),
    sample('Gradient', (ctx) => {
      const g = ctx.createLinearGradient(0, 0, 512, 0)
      g.addColorStop(0, '#1b1066')
      g.addColorStop(1, '#ffb840')
      ctx.fillStyle = g
      ctx.fillRect(0, 0, 512, 256)
    }),
    sample(
      'Soft edge',
      (ctx) => {
        const g = ctx.createRadialGradient(256, 128, 65, 256, 128, 120)
        g.addColorStop(0, '#ec4030')
        g.addColorStop(1, '#ec403000')
        ctx.fillStyle = g
        ctx.fillRect(0, 0, 512, 256)
      },
      true,
    ),
  ]
}

async function render(svg: string, width: number, height: number) {
  const img = new Image()
  img.src = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
  try {
    await img.decode()
    const ctx = surface(width, height)
    ctx.drawImage(img, 0, 0, width, height)
    return ctx
  } finally {
    URL.revokeObjectURL(img.src)
  }
}
const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]
const button = document.querySelector('button')!
const status = document.querySelector('[role=status]')!
const rows = document.querySelector('tbody')!
const previews = document.querySelector('#previews')!

// Sum black ink over the first line's vertical extent. An image-wide mean
// alone can hide a lost hairline in a broad field of white.
function weakColumns(data: Uint8ClampedArray, width: number) {
  let weak = 0
  for (let x = 20; x < 492; x++) {
    let ink = 0
    for (let y = 20; y < 55; y++) {
      const p = 4 * (y * width + x)
      ink += ((255 - data[p]) * data[p + 3]) / 255
    }
    if (ink < 127.5) weak++
  }
  return weak
}

async function measure(
  name: string,
  image: RasterImage,
  keepAlpha = false,
  lines?: 'default' | 'fine',
  gradient = false,
) {
  status.textContent = 'Tracing ' + name
  await new Promise((resolve) => setTimeout(resolve, 30))
  const { width, height, data } = image
  const options = { ...DEFAULT_OPTIONS, keepAlpha }
  if (gradient) options.colorCount = 'gradient'
  let working = image
  if (lines === 'fine') {
    const canvas = new OffscreenCanvas(width, height)
    canvas
      .getContext('2d')!
      .putImageData(new ImageData(data as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0)
    working = (await fileToRasterImage(await canvas.convertToBlob(), 2)).image
    options.smoothness = 0
  }
  const trace = () => vectorize(working, options, undefined, image)
  const { svg } = trace()
  const times: number[] = [],
    segments: number[] = []
  for (let i = 0; i < 5; i++) {
    const start = performance.now()
    const result = trace()
    times.push(performance.now() - start)
    if (result.stats.timings.segment !== undefined) segments.push(result.stats.timings.segment)
    if (result.svg !== svg) throw new Error('Inconsistent SVG for ' + name)
  }
  const output = await render(svg, width, height)
  const pixels = output.getImageData(0, 0, width, height).data
  let rgb = 0,
    alpha = 0
  for (let p = 0; p < data.length; p += 4) {
    const a = data[p + 3],
      b = pixels[p + 3]
    alpha += Math.abs(a - b)
    for (let c = 0; c < 3; c++)
      rgb += Math.abs((255 - data[p + c]) * a - (255 - pixels[p + c]) * b) / 255
  }
  const row = rows.insertRow()
  for (const value of [
    name,
    working.width + '×' + working.height,
    median(times).toFixed(1),
    segments.length ? median(segments).toFixed(1) : '—',
    (svg.length / 1024).toFixed(1),
    (rgb / (width * height * 3)).toFixed(2),
    keepAlpha ? (alpha / (width * height)).toFixed(2) : '—',
  ])
    row.insertCell().textContent = value
  const details = document.createElement('details')
  const title = document.createElement('summary')
  title.textContent = lines
    ? name + ' · ' + weakColumns(pixels, width) + ' of 472 columns below half strength'
    : name
  const original = surface(width, height)
  original.putImageData(new ImageData(data as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0)
  details.append(title, original.canvas, output.canvas)
  previews.append(details)
}

button.onclick = async () => {
  button.disabled = true
  rows.replaceChildren()
  previews.replaceChildren()
  const files = Array.from(document.querySelector('input')!.files ?? [])
  try {
    const [lines, ...rest] = samples()
    await measure(lines.name, lines.image, false, 'default')
    await measure('Thin lines ×2, smoothness 0', lines.image, false, 'fine')
    for (const s of rest) {
      await measure(s.name, s.image, s.keepAlpha)
      if (s.name !== 'Corners')
        await measure(s.name + ' · auto + gradients', s.image, s.keepAlpha, undefined, true)
    }
    for (const path of ['icon-512.png', 'og.png']) {
      const blob = await (await fetch('/' + path)).blob()
      await measure(path, (await fileToRasterImage(blob)).image)
    }
    for (const file of files) await measure(file.name, (await fileToRasterImage(file)).image)
    status.textContent = 'Complete'
  } catch (e) {
    status.textContent = String(e)
  } finally {
    button.disabled = false
  }
}
