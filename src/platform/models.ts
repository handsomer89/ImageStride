import {
  automaticPreferences,
  cleanPreferences,
  resolveChoice,
  type Preferences,
} from '../core/strategies'
import { isMatteQuality } from '../engine/masks/cutout'
import { desktop } from './desktop'
import { inferenceMessage } from './inferenceError.ts'
import { fullSize } from '../engine/fullSize.ts'
import type {
  ModelId,
  ModelInfo,
  ModelState,
  VisionTask,
  StrengthMap,
  ObjectPoint,
  ModelPlan,
  InferenceResult,
} from './modelTypes'

export type ModelLibrary = {
  catalog: ModelInfo[]
  state: Partial<Record<ModelId, ModelState>>
  error?: string
  loaded: boolean
  preferences: Preferences
  automatic: boolean
  plans?: ModelPlan[]
  tier?: ModelPlan['tier']
  initialMode?: ModelPlan['tier'] | 'custom' | 'skip' | 'choose'
}
function readPreferences() {
  const fallback = cleanPreferences({})
  try {
    const key = localStorage.getItem('model-strategies')
    if (key !== null) {
      const saved = JSON.parse(key)
      if (saved?.automatic !== true) return { preferences: cleanPreferences(saved), automatic: false }
    } else {
      // Honor legacy overrides without changing their values or writing on startup.
      if (localStorage.getItem('pose-quality') === 'lite') fallback.pose = 'lite'
      if (localStorage.getItem('group-detection') === 'off') fallback.faces = 'base'
      if (fallback.pose === 'lite' || fallback.faces === 'base')
        return { preferences: fallback, automatic: false }
    }
  } catch {}
  return { preferences: fallback, automatic: true }
}
const listeners = new Set<() => void>()
let snapshot: ModelLibrary = {
  catalog: [],
  state: {},
  loaded: false,
  ...readPreferences(),
}
export function preferred(name: string) {
  return resolveChoice(name, snapshot.preferences, installed)
}
export function method(name: string) {
  const choice = preferred(name)
  return (choice.active ?? choice.selected).id
}
export function activeCutout(existing = false) {
  // A previously computed segmentation remains usable even if its model
  // has since been uninstalled. Never schedule an implicit download.
  const choice = resolveChoice(
    'cutout',
    snapshot.preferences,
    (id) => installed(id) || (existing && id === 'segment'),
  )
  const id = choice.active?.id
  return isMatteQuality(id) ? id : undefined
}
export function setPreferences(next?: Preferences) {
  const preferences = next ? cleanPreferences(next) : cleanPreferences({})
  try {
    localStorage.setItem('model-strategies', JSON.stringify(next ? preferences : { automatic: true }))
    publish({ preferences, automatic: !next, error: undefined })
  } catch {
    publish({ error: '无法保存算法选择，请检查本机存储权限。' })
  }
}
function savedTier() {
  try {
    const tier = localStorage.getItem('model-bundle')
    if (tier === 'light' || tier === 'standard') return tier
  } catch {}
}
function rememberTier(tier: ModelPlan['tier']) {
  try {
    localStorage.setItem('model-bundle', tier)
    return { tier, error: undefined }
  } catch {
    return { tier, error: '无法保存模型选择，请检查本机存储权限。' }
  }
}
export function chooseBundle(tier: ModelPlan['tier']) {
  publish(rememberTier(tier))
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
  if (snapshot.automatic && snapshot.plans) {
    const next = automaticPreferences(snapshot.tier, installed)
    if (Object.keys(next).some((key) => next[key] !== snapshot.preferences[key])) snapshot.preferences = next
  }
  listeners.forEach((update) => update())
}
export const installed = (id: ModelId) => snapshot.state[id]?.state === 'ready'
export const busy = (id: ModelId) =>
  ['checking', 'queued', 'downloading'].includes(snapshot.state[id]?.state ?? 'missing')
export function currentPlan() {
  const pose = preferred('pose').active?.requires[0]
  const face = installed('face')
  return {
    face,
    pose: pose === 'pose-heavy' || pose === 'pose-lite' ? pose : undefined,
    group: preferred('faces').active?.id === 'group',
  }
}
function record(event: ModelState) {
  publish({ state: { ...snapshot.state, [event.id]: event } })
}
// Re-scan only the installed files. Installer hints and the saved tier apply
// once at startup and must never be replayed when changing folders.
export async function refreshModels() {
  try {
    const { catalog, states, plans } = await desktop!.modelList()
    publish({ catalog, plans, state: Object.fromEntries(states.map((s) => [s.id, s])), error: undefined })
  } catch {
    publish({ state: {}, error: '读取模型目录失败，请检查本机存储空间和权限。' })
    throw Error('读取模型目录失败，请检查本机存储空间和权限。')
  }
}
let boot: Promise<ModelId[]> | undefined
export function initModels(): Promise<ModelId[]> {
  if (!desktop) return Promise.resolve([])
  if (!boot) {
    desktop.onModelEvent(record)
    boot = desktop
      .modelList()
      .then(({ catalog, states, initial, plans, initialMode }) => {
        publish({
          catalog,
          state: Object.fromEntries(states.map((s) => [s.id, s])),
          loaded: true,
          plans,
          initialMode: initialMode === 'choose' && (savedTier() || states.some(s => s.state === 'ready'))
            ? undefined : initialMode,
          ...(initialMode === 'light' || initialMode === 'standard'
            ? rememberTier(initialMode)
            : { tier: savedTier() }),
        })
        // The exact installer selection wins over RAM, other variants and
        // algorithm preferences. Only verified copies of the same IDs count.
        return initial.filter((id) => !installed(id))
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

const samplingKey = 'ImageStride.VisionSampling'
export function samplingEnabled() {
  try {
    return localStorage.getItem(samplingKey) !== 'off'
  } catch {
    return false
  }
}
export function setSamplingEnabled(value: boolean) {
  localStorage.setItem(samplingKey, value ? 'on' : 'off')
}

const adapterKey = 'ImageStride.DirectML'
export function preferredAdapter() {
  try {
    const value = localStorage.getItem(adapterKey)
    return value && value.length <= 64 ? value : 'auto'
  } catch {
    return 'auto'
  }
}
export function setPreferredAdapter(value: string) {
  localStorage.setItem(adapterKey, value)
}
type InferenceStats = Pick<
  InferenceResult<VisionTask>,
  'backend' | 'deviceId' | 'ms' | 'fallback' | 'selection' | 'cold' | 'memoryMiB'
> & { variant?: ModelId }
export const inferenceStats: Partial<Record<VisionTask, InferenceStats>> = {}
export async function infer<T extends VisionTask>(
  task: T,
  image: ImageData,
  gpu: boolean,
  options: {
    strength?: number
    strengthMap?: StrengthMap
    rect?: import('./modelTypes').PixelRect
    variant?: ModelId
    denoiseWindow?: import('./modelTypes').DenoiseWindow
    points?: readonly ObjectPoint[]
    signal?: AbortSignal
    progress?: (done: number, total: number) => void
  } = {},
) {
  if (!desktop) throw Error('本地模型仅在桌面版运行')
  const { signal, progress, strength, strengthMap, rect, variant, denoiseWindow } = options
  signal?.throwIfAborted()
  const requestId =
    task === 'denoise' || task === 'detail' || task === 'object' || signal || progress
      ? crypto.randomUUID()
      : undefined
  const stop = () => void desktop?.inferenceStop(requestId).catch(() => {})
  const release =
    progress &&
    desktop.onDetailProgress((e) => {
      if (e.requestId === requestId) progress(e.done, e.total)
    })
  signal?.addEventListener('abort', stop, { once: true })
  try {
    const preferred = preferredAdapter()
    const output = await fullSize.run(signal, () => desktop!.inference(
      {
        task,
        requestId,
        rgba: image.data,
        width: image.width,
        height: image.height,
        gpu: gpu && preferred !== 'cpu',
        ...(task === 'object'
          ? { points: options.points }
          : { strength, strengthMap, rect, variant, denoiseWindow }),
      },
      preferred,
      samplingEnabled(),
    ))
    signal?.throwIfAborted()
    const { backend, deviceId, ms, fallback, selection, cold, memoryMiB } = output
    inferenceStats[task] = { backend, deviceId, ms, fallback, variant, selection, cold, memoryMiB }
    return output
  } catch (error) {
    signal?.throwIfAborted()
    throw Error(inferenceMessage(error))
  } finally {
    signal?.removeEventListener('abort', stop)
    release?.()
  }
}
