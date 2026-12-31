import { precisionRoute, precisionFallbackReason } from '../../engine/precision/policy.ts'
import { embedJpegSrgb } from '../../engine/precision/encode.ts'
import { tr } from '../../i18n/index.ts'
import type { PrecisionFrame, preparePrecision } from '../../engine/precision/client'
import type { Photo } from '../../core/model'
import type { DetailOptions } from '../../engine/detail'
import type { NetworkOptions } from '../../engine/develop/neural'
import type { DetailSettings } from '../../engine/masks/detail'
import type { OutputFormat } from './exportPresets'
import { fitJpeg, JpegSizeError, limitBytes, maxAttempts, type JpegLimit } from './jpegLimit.ts'

export type RenderPhoto = (
  photo: Photo,
  maxEdge: number,
  detail?: DetailOptions,
  noise?: NetworkOptions,
  decoded?: HTMLCanvasElement,
) => Promise<HTMLCanvasElement>
export type PreparedPhoto = { photo: Photo; decoded?: HTMLCanvasElement; warnings?: string[] }
export type OutputLook = {
  key: string
  prepare: (photo: Photo, signal: AbortSignal, report: (stage: string) => void) => Promise<PreparedPhoto>
}
export type OutputRequest = {
  photo: Photo
  maxEdge: number
  detail?: DetailSettings
  format: OutputFormat
  precision?: true
  // Snapshot the workspace preference at batch start, including background jobs.
  route?: ReturnType<typeof precisionRoute>
  quality: number
  jpegLimit?: JpegLimit
  look?: OutputLook
}
export type EncodedPhoto = {
  blob: Blob
  backend?: PrecisionFrame['backend']
  fallback?: string
  width: number
  height: number
  quality?: number
  warnings?: string[]
}
export type OutputRaster = HTMLCanvasElement | (Omit<PrecisionFrame, 'display'> & Partial<Pick<PrecisionFrame, 'display'>>)
type Frame = {
  raster: OutputRaster
  // Keep the resolved edit for a possible codec retry. Never pin the analysis canvas.
  prepared: Pick<PreparedPhoto, 'photo' | 'warnings'>
  fallback?: string
}
type PrepareDepth = (...args: Parameters<typeof preparePrecision>) => Promise<Omit<PrecisionFrame, 'display'>>
type Progress = (stage: string, ratio: number) => void
type Cached<T> = { photo: Photo; key: string; value: T }
type Revision = (photo: Photo, signal: AbortSignal) => Promise<string>

// Only frames returned by the output renderer belong to this encoder.
function releaseFrame({ raster }: Frame) {
  if ('release' in raster) raster.release()
  else raster.width = raster.height = 0
}

// A dialog holds a fixed snapshot of each source. Path and naming affect only
// delivery. A crop, enhancement, format, quality or byte change invalidates proof.
function routeFor(request: OutputRequest) {
  return request.precision ? 'required' : request.route ?? precisionRoute(request.photo)
}

// The output size setting replaces any enlargement saved on the photo.
function fallbackReason(photo: Photo, error?: unknown) {
  if (!photo.edit.detail) return precisionFallbackReason(photo, error)
  return precisionFallbackReason({ ...photo, edit: { ...photo.edit, detail: undefined } }, error)
}

export function usesLinearInput(request: OutputRequest) {
  const route = routeFor(request)
  return route === 'required' || (route === 'auto' && !request.detail && !fallbackReason(request.photo))
}

function rasterKey(request: OutputRequest) {
  return JSON.stringify([request.maxEdge, request.detail, request.look?.key, routeFor(request)])
}
export function outputKey(request: OutputRequest) {
  const { format, quality, jpegLimit } = request
  return JSON.stringify([rasterKey(request), format, quality, jpegLimit && limitBytes(jpegLimit)])
}

function encode(canvas: HTMLCanvasElement, format: OutputFormat, quality: number) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob?.size && blob.type === format) resolve(blob)
        else reject(new Error('编码失败，请减小输出尺寸后重试'))
      },
      format,
      quality / 100,
    )
  })
}

async function standardRaster(
  { photo, decoded }: PreparedPhoto,
  { maxEdge, detail }: OutputRequest,
  render: RenderPhoto,
  signal: AbortSignal,
  report: Progress,
) {
  const neural = !!photo.edit.develop?.neural
  return render(
    photo,
    maxEdge,
    detail && {
      ...detail,
      signal,
      progress: (done, total) =>
        report(
          tr(detail.model === 'bicubic' ? '经典放大 {0}%' : '超清 {0}%', Math.round((done / total) * 100)),
          (neural ? 0.45 : 0) + ((neural ? 0.45 : 0.9) * done) / total,
        ),
    },
    {
      signal,
      progress: (done, total) =>
        report(
          done === total ? '处理中' : tr('AI 降噪 {0}%', Math.round((done / total) * 100)),
          ((detail ? 0.45 : 0.9) * done) / total,
        ),
    },
    decoded,
  )
}

async function encodeFrame(
  frame: Frame,
  { format, quality, jpegLimit }: OutputRequest,
  signal: AbortSignal,
  report: Progress,
): Promise<EncodedPhoto> {
  const { raster, prepared: { warnings }, fallback } = frame
  const compress = async (q: number) => {
    if ('encode' in raster) {
      const blob = await raster.encode(format, q, signal)
      signal.throwIfAborted()
      if (!blob?.size || blob.type !== format) throw Error('高精度编码失败')
      return blob
    }
    const blob = await encode(raster, format, q)
    // The standard compositor uses an sRGB canvas. Count the profile in
    // every automatic JPEG trial without changing legacy preset byte limits.
    return fallback && format === 'image/jpeg' ? embedJpegSrgb(blob) : blob
  }
  const size = {
    width: raster.width,
    height: raster.height,
    ...('backend' in raster ? { backend: raster.backend } : {}),
    ...(warnings?.length ? { warnings } : {}),
    ...(fallback ? { fallback } : {}),
  }
  signal.throwIfAborted()
  if (format === 'image/jpeg' && jpegLimit) {
    const result = await fitJpeg(quality, jpegLimit, signal, (q, attempt) => {
      report(tr('试算 JPEG · 质量 {0}%', q), 0.9 + (attempt / maxAttempts) * 0.09)
      return compress(q)
    })
    return { ...size, ...result }
  }
  report('正在编码', 0.9)
  return { ...size, blob: await compress(quality) }
}

// Only an explicit trial can retain one full-resolution canvas. Normal batches
// process one frame at a time and take the exact proof bytes when available.
export class OutputEncoder {
  private frame?: Cached<Frame>
  private proof?: Cached<EncodedPhoto | JpegSizeError>

  private readonly highDepth?: PrepareDepth

  private readonly revisionOf?: Revision
  private revision?: string

  constructor(highDepth?: PrepareDepth, revisionOf?: Revision) {
    this.highDepth = highDepth
    this.revisionOf = revisionOf
  }

  // The immutable edit snapshot cannot tell us if a file was replaced in place.
  // A missing revision disallows reuse, not a fresh render (e.g. embedded photos).
  async checkRevision(photo: Photo, signal: AbortSignal) {
    if (!this.revisionOf || photo.sample !== undefined) return true
    const next = await this.revisionOf(photo, signal).catch(() => undefined)
    signal.throwIfAborted()
    const matches = !!next && next === this.revision
    if (!matches) this.clear()
    this.revision = next
    return matches
  }

  private dropFrame() {
    if (this.frame) releaseFrame(this.frame.value)
    this.frame = undefined
  }

  clear() {
    this.dropFrame()
    this.proof = undefined
  }

  hasTrial(photo: Photo) {
    return this.proof?.photo === photo || this.frame?.photo === photo
  }

  beginBatch<T extends OutputRequest>(requests: T[]) {
    const pending = requests.find((item) => item.photo === this.frame?.photo)
    if (!pending || this.frame?.key !== rasterKey(pending)) {
      this.clear()
      return
    }
    const exact = this.proof?.key === outputKey(pending)
    if (exact) this.dropFrame()
    return { pending, failed: exact && this.proof?.value instanceof JpegSizeError }
  }

  async prepare(
    request: OutputRequest,
    render: RenderPhoto,
    signal: AbortSignal,
    report: Progress,
    trial = false,
    inspect?: (raster: OutputRaster) => Promise<void>,
  ): Promise<EncodedPhoto> {
    signal.throwIfAborted()
    const { photo, format } = request
    if (format === 'image/tiff' && !request.precision) throw Error('高精度像素格式无效')
    const route = routeFor(request)
    if (route === 'required' && request.detail)
      throw Error('高精度处理仅支持原尺寸和限制长边，请切换输出尺寸')
    if (trial || this.proof?.photo === photo || this.frame?.photo === photo) {
      await this.checkRevision(photo, signal)
      signal.throwIfAborted()
    }
    const key = outputKey(request)
    const frameKey = rasterKey(request)
    const cached = this.proof?.photo === photo && this.proof.key === key ? this.proof.value : undefined
    if (cached) {
      if (!trial) this.clear()
      if (cached instanceof JpegSizeError) throw cached
      return cached
    }
    const retained = this.frame?.photo === photo && this.frame.key === frameKey ? this.frame.value : undefined
    if (retained) this.frame = undefined // transfer ownership without terminating its worker
    if (trial || retained || this.frame?.photo === photo || this.proof?.photo === photo) this.clear()
    const finish = async (frame: Frame) => {
      let reading: Promise<void> | undefined
      try {
        const value = await encodeFrame(frame, request, signal, report)
        signal.throwIfAborted()
        // A failed display pass must never turn a successful high-depth
        // encode into a second render on the ordinary path.
        if (inspect && !trial && !retained && !frame.fallback && !request.look && !request.detail &&
            !request.maxEdge && format === 'image/png') {
          // Let the file write proceed immediately. Only the optional reader
          // extends the raster lifetime, never a second render or encoding.
          reading = Promise.resolve().then(() => inspect(frame.raster)).catch(() => {})
        }
        if (trial) {
          this.frame = { photo, key: frameKey, value: frame }
          this.proof = { photo, key, value }
        }
        return value
      } catch (error) {
        if (trial && error instanceof JpegSizeError) {
          this.frame = { photo, key: frameKey, value: frame }
          this.proof = { photo, key, value: error }
        }
        throw error
      } finally {
        if (reading) void reading.then(() => releaseFrame(frame))
        else if (this.frame?.value !== frame) releaseFrame(frame)
      }
    }
    if (retained && !('encode' in retained.raster)) return finish(retained)

    // Resolve the look once. Failure or cancellation here must never retry a
    // different edit. Only the rendering/encoding backend may change.
    const resolved: PreparedPhoto = retained?.prepared ?? (request.look
      ? await request.look.prepare(photo, signal, stage => report(stage, 0))
      : { photo })
    if (signal.aborted && resolved.decoded) resolved.decoded.width = resolved.decoded.height = 0
    signal.throwIfAborted()
    const prepared = { photo: resolved.photo, warnings: resolved.warnings }
    let { decoded } = resolved
    let fallback: string | undefined
    if (route === 'auto' || route === 'required') {
      if (route === 'auto' && !retained)
        fallback = request.detail ? '放大 2 倍' : fallbackReason(prepared.photo)
      if (!this.highDepth) fallback = '高精度处理不可用'
      if (this.highDepth && !fallback) {
        // A preset can prepare a canvas for inference. Never use it as RGB16 input.
        if (decoded) {
          decoded.width = decoded.height = 0
          decoded = undefined
        }
        if (!retained) report('正在读取高精度原片…', 0)
        let frame = retained
        try {
          frame ??= { prepared, raster: await this.highDepth(prepared.photo, request.maxEdge, signal) }
          return await finish(frame)
        } catch (error) {
          signal.throwIfAborted()
          if (route === 'required' || error instanceof JpegSizeError ||
              (error instanceof Error && error.name === 'AbortError'))
            throw error
          fallback = frame ? '高精度编码失败' : fallbackReason(prepared.photo, error) ?? '无法读取或处理高精度原片'
        }
      }
      if (route === 'required') throw Error(fallback)
      report(tr('已切换为普通导出 · {0}', tr(fallback)), 0)
    }
    const raster = await standardRaster({ ...prepared, decoded }, request, render, signal, report)
    return finish({ prepared, raster, fallback })
  }
}
