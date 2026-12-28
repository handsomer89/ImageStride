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
  quality: number
  jpegLimit?: JpegLimit
  look?: OutputLook
}
export type EncodedPhoto = {
  blob: Blob
  backend?: PrecisionFrame['backend']
  width: number
  height: number
  quality?: number
  warnings?: string[]
}
type Frame = { raster: HTMLCanvasElement | PrecisionFrame; warnings?: string[] }
type Progress = (stage: string, ratio: number) => void
type Cached<T> = { photo: Photo; key: string; value: T }

// A dialog holds a fixed snapshot of each source. Path and naming affect only
// delivery. A crop, enhancement, format, quality or byte change invalidates proof.
function rasterKey(request: OutputRequest) {
  return JSON.stringify([request.maxEdge, request.detail, request.look?.key, request.precision])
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

async function rasterize(
  { photo: original, maxEdge, detail, look, precision }: OutputRequest,
  render: RenderPhoto,
  signal: AbortSignal,
  report: Progress,
  highDepth?: typeof preparePrecision,
): Promise<Frame> {
  if (precision && (detail || !highDepth))
    throw Error('高精度处理仅支持原尺寸和限制长边，请切换输出尺寸')
  // Resolve the preset lazily, after checking both caches. One trial may
  // reuse its frame for several quality limits without rerunning detection.
  const { photo, decoded, warnings }: PreparedPhoto = look
    ? await look.prepare(original, signal, (stage) => report(stage, 0))
    : { photo: original }
  signal.throwIfAborted()
  if (precision && highDepth) {
    // A preset can prepare a canvas for inference. Never use it as RGB16 input.
    if (decoded) decoded.width = decoded.height = 0
    report('正在读取高精度原片…', 0)
    return { raster: await highDepth(photo, maxEdge, signal), warnings }
  }
  const neural = !!photo.edit.develop?.neural
  const canvas = await render(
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
  return { raster: canvas, warnings }
}

// Only an explicit trial can retain one full-resolution canvas. Normal batches
// process one frame at a time and take the exact proof bytes when available.
export class OutputEncoder {
  private frame?: Cached<Frame>
  private proof?: Cached<EncodedPhoto | JpegSizeError>

  private readonly highDepth?: typeof preparePrecision

  constructor(highDepth?: typeof preparePrecision) {
    this.highDepth = highDepth
  }

  private dropFrame() {
    const raster = this.frame?.value.raster
    if (raster && 'release' in raster) raster.release()
    this.frame = undefined
  }

  clear() {
    this.dropFrame()
    this.proof = undefined
  }

  beginBatch(requests: OutputRequest[]) {
    const pending = requests.find((item) => item.photo === this.frame?.photo)
    if (!pending) this.clear()
    else if (this.proof?.key === outputKey(pending)) this.dropFrame()
    else if (this.frame?.key !== rasterKey(pending)) this.clear()
  }

  async prepare(
    request: OutputRequest,
    render: RenderPhoto,
    signal: AbortSignal,
    report: Progress,
    trial = false,
  ): Promise<EncodedPhoto> {
    signal.throwIfAborted()
    const { photo, format, quality, jpegLimit } = request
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
    if (format === 'image/tiff' && !request.precision) throw Error('高精度像素格式无效')
    const frame = retained ?? (await rasterize(request, render, signal, report, this.highDepth))
    const { raster, warnings } = frame
    const compress = (q: number) => 'encode' in raster
      ? raster.encode(format, q, signal)
      : encode(raster, format, q)
    const size = {
      width: raster.width,
      height: raster.height,
      ...('backend' in raster ? { backend: raster.backend } : {}),
      ...(warnings?.length ? { warnings } : {}),
    }
    try {
      signal.throwIfAborted()
      let value: EncodedPhoto
      if (format === 'image/jpeg' && jpegLimit) {
        const result = await fitJpeg(quality, jpegLimit, signal, (q, attempt) => {
          report(tr('试算 JPEG · 质量 {0}%', q), 0.9 + (attempt / maxAttempts) * 0.09)
          return compress(q)
        })
        value = { ...size, ...result }
      } else {
        report('正在编码', 0.9)
        value = { ...size, blob: await compress(quality) }
      }
      signal.throwIfAborted()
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
      if ('release' in raster && this.frame?.value !== frame) raster.release()
    }
  }
}
