import type { Edit } from '../../core/model.ts'
import { checkSurface, type LinearSurface, type Rgb16 } from './surface.ts'
import { renderCpu, unsupportedEdit, type SkinCache, type ManualWarpCache } from './cpu.ts'
import { renderWebGpu, type GpuSession } from './webgpu.ts'

export type PrecisionBackend = { byteAssets?: boolean } & (
  | { kind: 'webgpu'; adapter: string; intermediate: string }
  | { kind: 'cpu'; reason: string }
)

type Result<T = Rgb16> = { image: T; backend: PrecisionBackend }

type Preview = {
  direct: boolean
  permitted: () => boolean
  skin?: SkinCache
  manual?: ManualWarpCache
}

// A regular caller always receives RGB16. Both live viewers can also
// present the very same grade directly, under their current GPU lease.
export function renderPrecision(
  input: LinearSurface, edit: Edit, maxEdge?: number, hardware?: boolean, session?: GpuSession,
): Promise<Result>
export function renderPrecision(
  input: LinearSurface, edit: Edit, maxEdge: number, hardware: boolean, session: GpuSession | undefined, preview: Preview,
): Promise<Result<Rgb16 | ImageBitmap>>
export async function renderPrecision(
  input: LinearSurface, edit: Edit, maxEdge = 0, hardware = true, session?: GpuSession, preview?: Preview,
): Promise<Result<Rgb16 | ImageBitmap>> {
  checkSurface(input)
  if (!Number.isInteger(maxEdge) || maxEdge < 0 || maxEdge > 65535) throw Error('高精度像素格式无效')
  if (unsupportedEdit(edit, false)) throw Error('部分效果需要普通导出，请关闭高精度处理以保留全部效果')
  let reason = 'disabled'
  if (hardware) {
    const result = await (session ? session.run(input, edit, maxEdge, false, !!preview?.direct)
      : renderWebGpu(input, edit, maxEdge)).catch(() => ({ reason: 'device' }))
    if ('reason' in result) reason = result.reason
    else if (preview && !preview.permitted()) {
      if ('close' in result.image) result.image.close()
      reason = 'memory'
    } else {
      if (preview?.manual) preview.manual.entry = undefined
      const { image, adapter, intermediate } = result
      return { image, backend: { kind: 'webgpu', adapter, intermediate } }
    }
  }
  return { image: renderCpu(input, edit, maxEdge, 64, preview?.skin, preview?.manual), backend: { kind: 'cpu', reason } }
}
