import { tr } from '../../i18n/index.ts'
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
  quality: number
  jpegLimit?: JpegLimit
  look?: OutputLook
}
export type EncodedPhoto = {
  blob: Blob
  width: number
  height: number
  quality?: number
  warnings?: string[]
}
type Frame = { canvas: HTMLCanvasElement; warnings?: string[] }
type Progress = (stage: string, ratio: number) => void
type Cached<T> = { photo: Photo; key: string; value: T }

// A dialog holds a fixed snapshot of each source. Path and naming affect only
// delivery. A crop, enhancement, format, quality or byte change invalidates proof.
function rasterKey(request: OutputRequest) {
  return JSON.stringify([request.maxEdge, request.detail, request.look?.key])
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
  { photo: original, maxEdge, detail, look }: OutputRequest,
  render: RenderPhoto,
  signal: AbortSignal,
  report: Progress,
): Promise<Frame> {
  // Resolve the preset lazily, after checking both caches. One trial may
  // reuse its frame for several quality limits without rerunning detection.
  const { photo, decoded, warnings }: PreparedPhoto = look
    ? await look.prepare(original, signal, (stage) => report(stage, 0))
    : { photo: original }
  signal.throwIfAborted()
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
  return { canvas, warnings }
}

// Only an explicit trial can retain one full-resolution canvas. Normal batches
// process one frame at a time and take the exact proof bytes when available.
export class OutputEncoder {
  private frame?: Cached<Frame>
  private proof?: Cached<EncodedPhoto | JpegSizeError>

  clear() {
    this.frame = undefined
    this.proof = undefined
  }

  beginBatch(requests: OutputRequest[]) {
    const pending = requests.find((item) => item.photo === this.frame?.photo)
    if (!pending) this.clear()
    else if (this.proof?.key === outputKey(pending)) this.frame = undefined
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
    if (trial || this.frame?.photo === photo || this.proof?.photo === photo) this.clear()
    const frame = retained ?? (await rasterize(request, render, signal, report))
    signal.throwIfAborted()
    if (trial) this.frame = { photo, key: frameKey, value: frame }
    const { canvas, warnings } = frame
    let value: EncodedPhoto
    const size = { width: canvas.width, height: canvas.height, ...(warnings?.length ? { warnings } : {}) }
    if (format === 'image/jpeg' && jpegLimit) {
      try {
        const result = await fitJpeg(quality, jpegLimit, signal, (q, attempt) => {
          report(tr('试算 JPEG · 质量 {0}%', q), 0.9 + (attempt / maxAttempts) * 0.09)
          return encode(canvas, format, q)
        })
        value = { ...size, ...result }
      } catch (error) {
        if (trial && error instanceof JpegSizeError) this.proof = { photo, key, value: error }
        throw error
      }
    } else {
      report('正在编码', 0.9)
      value = { ...size, blob: await encode(canvas, format, quality) }
    }
    signal.throwIfAborted()
    if (trial) this.proof = { photo, key, value }
    return value
  }
}
