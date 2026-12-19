// Includes translucent bands added to the 16 selectable base colors.
export const MAX_COLORS = 32

export interface RasterImage {
  width: number
  height: number
  data: Uint8ClampedArray // RGBA, length = width*height*4
}

/** A soft-edged circle with its own black/white point, blended into the global levels.
 *  Fractions: cx of image width, cy of image height, inner/outer of image WIDTH (so it stays
 *  round and in place across scale changes). outer >= inner. */
export interface LocalCircle {
  cx: number
  cy: number
  inner: number // full-strength radius
  outer: number // zero-strength radius
  blackPoint: number // 0..254
  whitePoint: number // 1..255
  hidden: boolean // kept in the list, but has no effect on the output
}

export interface PipelineOptions {
  colorCount: number | 'auto' | 'gradient' // 2..16 when numeric
  smoothness: number // 0..1; scales Bézier fit tolerance
  despeckleSize: number // regions smaller than this (px) get merged
  mergePaths: boolean // one <path> per palette color
  transparentBg: boolean // skip background-colored regions
  optimize: boolean // compact path serialization
  blackPoint: number // levels black point, 0..255
  whitePoint: number // levels white point, 0..255
  blurRadius: number // pre-blur box radius, px
  saturation: number // 1 = unchanged
  flatten: number // 0..1, divides out a fitted illumination gradient (uneven lighting)
  gapClosing: number // 0–3 px, bridges dashed thin strokes
  colorOverrides: (string | null)[] | null // output recolor by palette index, '#rrggbb'; null = detected
  stackedShapes: boolean // solid shapes painted in containment order, no holes
  keepAlpha: boolean // trace the alpha channel into translucent fills; off = composite onto white
  localCircles: LocalCircle[] // stacked in painter order; [] = none
}

export const DEFAULT_OPTIONS: PipelineOptions = {
  colorCount: 'auto',
  smoothness: 0.5,
  despeckleSize: 4,
  mergePaths: true,
  transparentBg: false,
  optimize: true,
  blackPoint: 0,
  whitePoint: 255,
  blurRadius: 0,
  saturation: 1,
  flatten: 0,
  gapClosing: 0,
  colorOverrides: null,
  stackedShapes: false,
  keepAlpha: false,
  localCircles: [],
}

export interface Palette {
  k: number
  colors: Uint8ClampedArray // k*4 straight (not premultiplied) RGBA
}

export interface Segmentation {
  labelMap: Int32Array // width*height, pixel -> region id (0..regionCount-1)
  regionColor: Int32Array // region id -> palette index
  regionSize: Int32Array // region id -> pixel count
  regionCount: number
}

/**
 * A maximal run of boundary edges shared by the same pair of regions. Stored once,
 * so both sides fit identical geometry. Open arcs run junction-to-junction; a closed
 * arc is a whole loop whose neighbor never changes.
 */
export interface BoundaryArc {
  points: Float64Array // interleaved x,y in canonical (first-traversal) direction
  closed: boolean // true: full loop (blob/border loop), no junction endpoints
}

export interface ArcRef {
  arc: number // index into Boundaries.arcs
  reversed: boolean // this region traverses the arc against stored direction
}

export interface RegionArcs {
  region: number
  loops: ArcRef[][] // one ArcRef list per boundary loop, in traversal order
}

export interface Boundaries {
  arcs: BoundaryArc[]
  regions: RegionArcs[]
}

export type StageName = 'pre' | 'palette' | 'segment' | 'boundaries' | 'corners' | 'fit' | 'svg'

export interface PipelineStats {
  gradient?: 'linear' | 'radial'
  pathCount: number
  pointCount: number
  timings: Partial<Record<StageName, number>> // ms
}

export interface VectorResult {
  svg: string
  stats: PipelineStats
}

// what the client resolves vectorize() with
export type ClientResult = VectorResult & { preImage?: RasterImage; palette?: number[] }

// Worker protocol
export type WorkerRequest = {
  type: 'vectorize'
  // Omitted on option edits. Worker messages are processed in order.
  image?: RasterImage
  options: PipelineOptions
  jobId: number
  // Scale-invariant palette source (the original ×1 decode). Sent only when the
  // source file changes — the worker caches it; palette estimation reads it so
  // swatch colors stay constant across scale changes.
  paletteImage?: RasterImage
}

export type WorkerResponse =
  | { type: 'progress'; jobId: number; stage: StageName }
  | {
      type: 'result'
      jobId: number
      result: VectorResult
      preImage?: RasterImage
      preKept?: boolean // preImage is the previous result's, not sent again
      palette: number[]
    }
  | { type: 'error'; jobId: number; stage: StageName | 'unknown'; message: string }
