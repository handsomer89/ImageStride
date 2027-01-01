import DecodeWorker from './decodeWorker?worker&inline'
import type { PrecisionBackend } from './pipeline'
import type { SrgbFrame } from './surface'

type Size = Pick<SrgbFrame, 'width' | 'height'>
type View = { mode: 'inspect' | 'fit'; edge: number }
export type Decode = Size & { file: Blob } & ({ mode: 'photo' } | View)
export type Proof = { bitmap: ImageBitmap; fit?: ImageBitmap }
type Reply = { photo: SrgbFrame; inspect: Proof; fit: Proof }

async function read<T extends Decode>(request: T, signal: AbortSignal) {
  signal.throwIfAborted()
  const worker = new DecodeWorker()
  let timer = 0
  let abort = () => {}
  try {
    return await new Promise<Reply[T['mode']]>((resolve, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      const fail = () => reject(Error('无法读取或处理高精度原片'))
      timer = window.setTimeout(fail, 300_000)
      worker.onerror = worker.onmessageerror = fail
      worker.onmessage = ({ data }) => data.error ? reject(Error(data.error)) : resolve(data)
      worker.postMessage(request)
    })
  } finally {
    window.clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    worker.terminate()
  }
}

export function decodePhoto(file: Blob, { width, height }: Size, signal: AbortSignal) {
  return read({ file, width, height, mode: 'photo' }, signal)
}

// Proofs always read the actual encoded file. Only standard output can
// carry alpha. Keep its browser bitmap intact including the alpha plane.
export async function decodeProof(
  { blob, width, height, backend }: Size & { blob: Blob; backend?: PrecisionBackend },
  signal: AbortSignal, view: View,
): Promise<Proof> {
  if (backend) return read({ file: blob, width, height, ...view }, signal)
  signal.throwIfAborted()
  const scale = Math.min(1, view.edge / Math.max(width, height))
  const bitmap = await createImageBitmap(blob, view.mode === 'inspect' ? undefined : {
    resizeWidth: Math.max(1, Math.round(width * scale)), resizeHeight: Math.max(1, Math.round(height * scale)),
    resizeQuality: 'high',
  })
  if (view.mode === 'inspect' && (bitmap.width !== width || bitmap.height !== height)) {
    bitmap.close()
    throw Error('原片尺寸已变化')
  }
  return { bitmap }
}
