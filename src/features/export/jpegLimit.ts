import { locale, tr } from '../../i18n/index.ts'
export type JpegLimit = { value: number; unit: 'KiB' | 'MiB' }
export type JpegFile = { blob: Blob; quality: number }

export function readLimit(raw: unknown): JpegLimit | undefined {
  if (!raw || typeof raw !== 'object') return
  const { value, unit } = raw as Partial<JpegLimit>
  if (typeof value !== 'number' || (unit !== 'KiB' && unit !== 'MiB')) return
  const bytes = limitBytes({ value, unit })
  if (!Number.isSafeInteger(bytes) || bytes < 1) return
  return { value, unit }
}

export function limitBytes(limit: JpegLimit) {
  return Math.floor(limit.value * (limit.unit === 'MiB' ? 1024 * 1024 : 1024))
}

export function fileSize(bytes: number) {
  return bytes >= 1048576 ? (bytes / 1048576).toFixed(2) + ' MiB' : (bytes / 1024).toFixed(2) + ' KiB'
}

export class JpegSizeError extends Error {
  constructor(bytes: number, limit: JpegLimit) {
    super(
      tr(
        'JPEG 超过 {0} {1} 上限，试算最小为 {2} 字节。请提高上限或手动缩小尺寸。',
        limit.value,
        limit.unit,
        bytes.toLocaleString(locale()),
      ),
    )
  }
}

// One attempt at the user's ceiling, at most seven bisections for 1–100,
// then three probes above the first oversize neighbour. JPEG encoders can
// produce small non-monotonic changes. Always enforce the actual byte count.
export const maxAttempts = 11

export async function fitJpeg(
  ceiling: number,
  target: JpegLimit,
  signal: AbortSignal,
  encode: (quality: number, attempt: number) => Promise<Blob>,
): Promise<JpegFile> {
  if (!Number.isInteger(ceiling) || ceiling < 1 || ceiling > 100 || !readLimit(target))
    throw Error('JPEG 质量或大小上限无效')
  const max = limitBytes(target)
  let best: JpegFile | undefined
  let smallest = Infinity
  const tried = new Set<number>()
  async function probe(quality: number) {
    signal.throwIfAborted()
    if (tried.has(quality) || tried.size >= maxAttempts) return false
    tried.add(quality)
    const blob = await encode(quality, tried.size)
    signal.throwIfAborted()
    if (!blob.size || blob.type !== 'image/jpeg') throw Error('JPEG 编码失败，请重试')
    smallest = Math.min(smallest, blob.size)
    if (blob.size > max) return false
    if (!best || quality > best.quality) best = { quality, blob }
    return true
  }
  if (!(await probe(ceiling))) {
    let low = 0
    let high = ceiling
    while (low + 1 < high) {
      const mid = Math.floor((low + high) / 2)
      if (await probe(mid)) low = mid
      else high = mid
    }
    for (let q = Math.min(ceiling - 1, high + 3); q > high; q--) {
      if (await probe(q)) break
    }
  }
  if (!best) throw new JpegSizeError(smallest, target)
  return best
}
