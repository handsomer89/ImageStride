import { desktop } from './desktop'
import type { ModelId, ModelInfo, ModelState, VisionTask, StrengthMap } from './modelTypes'

export type ModelLibrary = {
  catalog: ModelInfo[]
  state: Partial<Record<ModelId, ModelState>>
  error?: string
  loaded: boolean
  pose: 'auto' | 'lite' | 'heavy'
  group: boolean
}
const listeners = new Set<() => void>()
let snapshot: ModelLibrary = {
  catalog: [],
  state: {},
  loaded: false,
  pose:
    localStorage.getItem('pose-quality') === 'lite'
      ? 'lite'
      : localStorage.getItem('pose-quality') === 'heavy'
        ? 'heavy'
        : 'auto',
  group: localStorage.getItem('group-detection') !== 'off',
}
export function models() {
  return snapshot
}
export function observeModels(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
function publish(changes: Partial<ModelLibrary>) {
  snapshot = { ...snapshot, ...changes }
  listeners.forEach((update) => update())
}
export const installed = (id: ModelId) => snapshot.state[id]?.state === 'ready'
export const busy = (id: ModelId) =>
  ['checking', 'queued', 'downloading'].includes(snapshot.state[id]?.state ?? 'missing')
export function currentPlan() {
  const lite = installed('pose-lite'),
    heavy = installed('pose-heavy')
  const pose = heavy && (!lite || snapshot.pose !== 'lite') ? 'pose-heavy' : lite ? 'pose-lite' : undefined
  const face = installed('face')
  return { face, pose, group: face && installed('yunet') && snapshot.group }
}
export function setDetection(pose: ModelLibrary['pose'], group: boolean) {
  localStorage.setItem('pose-quality', pose)
  localStorage.setItem('group-detection', group ? 'on' : 'off')
  publish({ pose, group })
}
function record(event: ModelState) {
  publish({ state: { ...snapshot.state, [event.id]: event } })
}
let boot: Promise<ModelId[]> | undefined
export function initModels(): Promise<ModelId[]> {
  if (!desktop) return Promise.resolve([])
  if (!boot) {
    desktop.onModelEvent(record)
    boot = desktop
      .modelList()
      .then(({ catalog, states, initial }) => {
        publish({ catalog, state: Object.fromEntries(states.map((s) => [s.id, s])), loaded: true })
        return initial
      })
      .catch(() => {
        publish({ loaded: true, error: '读取模型目录失败，请检查本机存储空间和权限。' })
        return []
      })
  }
  return boot
}
export async function installModels(ids: ModelId[], proxy = false) {
  publish({ error: undefined })
  try {
    const result = await desktop!.modelInstall(ids, proxy)
    if (Array.isArray(result)) result.forEach(record)
  } catch {
    publish({ error: '模型下载未完成，请检查网络与存储空间，或选择导入本地文件。' })
  }
}
export async function manageModel(id: ModelId, action: 'import' | 'cancel' | 'remove') {
  publish({ error: undefined })
  try {
    const result =
      action === 'import'
        ? await desktop!.modelImport(id)
        : action === 'remove'
          ? await desktop!.modelRemove(id)
          : await desktop!.modelCancel(id)
    if (result) record(result)
  } catch {
    publish({
      error:
        action === 'import' ? '导入失败，请核对文件大小和 SHA-256。' : '操作失败，模型文件可能正在使用。',
    })
  }
}

export const inferenceStats: Partial<Record<VisionTask, { backend: string; ms: number; fallback: boolean }>> =
  {}
export async function infer<T extends VisionTask>(
  task: T,
  image: ImageData,
  gpu: boolean,
  strength?: number,
  strengthMap?: StrengthMap,
) {
  if (!desktop) throw Error('本地模型仅在桌面版运行')
  const output = await desktop.inference({
    task,
    rgba: image.data,
    width: image.width,
    height: image.height,
    gpu,
    strength,
    strengthMap,
  })
  const { backend, ms, fallback } = output
  inferenceStats[task] = { backend, ms, fallback }
  return output
}
