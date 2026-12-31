import type { Edit } from '../../core/model.ts'
import { checkSurface, type LinearSurface, type Rgb16 } from './surface.ts'
import { renderCpu, unsupportedEdit, type SkinCache, type ManualWarpCache } from './cpu.ts'
import { renderWebGpu, type GpuSession } from './webgpu.ts'

export type PrecisionBackend = { byteAssets?: boolean } & (
  | { kind: 'webgpu'; adapter: string; intermediate: string }
  | { kind: 'cpu'; reason: string }
)

type Result = { image: Rgb16; backend: PrecisionBackend }

// An explicitly requested high-depth file must never be manufactured by
// expanding the ordinary 8-bit compositor's result. Backends may fall back
// only when every active edit is accounted for.
export async function renderPrecision(
  input: LinearSurface,
  edit: Edit,
  maxEdge = 0,
  hardware = true,
  session?: GpuSession,
  skin?: SkinCache,
  manual?: ManualWarpCache,
): Promise<Result> {
  checkSurface(input)
  if (!Number.isInteger(maxEdge) || maxEdge < 0 || maxEdge > 65535) throw Error('高精度像素格式无效')
  if (unsupportedEdit(edit, false)) throw Error('部分效果需要普通导出，请关闭高精度处理以保留全部效果')
  let reason = 'disabled'
  if (hardware) {
    const result = await renderWebGpu(input, edit, maxEdge, { session }).catch(() => ({ reason: 'device' }))
    if ('image' in result) {
      if (manual) manual.entry = undefined
      const { image, adapter, intermediate } = result
      return { image, backend: { kind: 'webgpu', adapter, intermediate } }
    }
    reason = result.reason
  }
  return { image: renderCpu(input, edit, maxEdge, 64, skin, manual), backend: { kind: 'cpu', reason } }
}
