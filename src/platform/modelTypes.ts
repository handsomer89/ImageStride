export type ModelId =
  | 'face'
  | 'pose-lite'
  | 'pose-heavy'
  | 'yunet'
  | 'abpn'
  | 'detail'
  | 'smooth'
  | 'segment'
  | 'matte'
  | 'biref'
  | 'biref-lite'
  | 'depth'
  | 'sface'
  | 'denoise'
  | 'quick'
  | 'drunet'
  | 'depth-full'
  | 'sam-encoder'
  | 'sam-decoder'
export type ModelInfo = {
  id: ModelId
  name: string
  model: string
  file: string
  detail: string
  requires?: ModelId[]
  bytes: number
  sha256: string
  license: string
  sourcePage: string
  sources: string[]
}
export type ModelPlan = {
  tier: 'light' | 'standard'
  ids: ModelId[]
  bytes: number
}
export type ModelState = {
  id: ModelId
  readOnly?: boolean
  broken?: boolean
  state: 'missing' | 'checking' | 'queued' | 'downloading' | 'ready' | 'error'
  received: number
  total: number
  error?: string
  source?: string
}
export type FaceBox = { x: number; y: number; w: number; h: number; score: number }
export type StrengthMap = {
  width: number
  height: number
  data: Uint8Array
  area?: { x: number; y: number; w: number; h: number }
}
export type PixelRect = { x: number; y: number; w: number; h: number }
export type DenoiseWindow = {
  fullWidth: number
  fullHeight: number
  x: number
  y: number
  noiseBin?: number
}
export type ObjectPoint = { x: number; y: number; positive: boolean }
type TileResult = { rgba: Uint8ClampedArray; tiles: number; width: number; height: number }
type TaskResult = {
  denoise: TileResult
  faces: { boxes: FaceBox[] }
  matte: { mask: Uint8ClampedArray }
  blemish: { mask: Uint8Array; rgba: Uint8ClampedArray; tiles: number }
  tone: { blend: Float32Array }
  detail: TileResult
  identity: { embedding: Float32Array }
  depth: { depth: Uint8Array }
  object: { mask: Uint8Array; reused: boolean; score: number }
}
export type VisionTask = keyof TaskResult
export type VisionRuntime = {
  state: 'missing' | 'ready' | 'prerequisites' | 'dependencies' | 'checking' | 'invalid' | 'failed' | 'downloading'
  size: number
  percent: number
}
export type GpuAdapter = {
  provider?: 'cuda' | 'coreml'
  key: string
  deviceId: number
  gpu: string
  vendor: 'nvidia' | 'amd' | 'intel' | 'apple' | 'other'
  vramGiB: number
  sharedGiB: number
}
export type InferenceResult<T extends VisionTask> = {
  backend: 'DirectML' | 'CUDA' | 'CoreML' | 'CPU'
  deviceId?: number
  ms: number
  fallback: boolean
  selection?: 'sample' | 'measured' | 'manual' | 'default'
  cold?: boolean
  memoryMiB?: number
} & TaskResult[T]
export type NoisePacket16 = {
  width: number
  height: number
  rgb16: Uint16Array
  transfer: 'linear' | 'srgb'
  rect: PixelRect
  denoiseWindow: DenoiseWindow
}
export type ModelLocations = { models: string; diffusion: string }
export type StorageUsage = {
  models: number
  diffusion: number
  profile: string
  cache: number
  engines: { id: string; name: string; path: string; bytes: number }[]
}
export type ModelBridge = {
  storageUsage: () => Promise<StorageUsage>
  clearOldCache: () => Promise<void>
  reinstallEngine: (edition: string) => Promise<void>
  modelLocations: () => Promise<ModelLocations>
  modelPickLocation: (kind: keyof ModelLocations) => Promise<string | undefined>
  modelChangeLocation: (kind: keyof ModelLocations, migrate: boolean) => Promise<ModelLocations & { retained?: boolean; refreshFailed?: boolean }>
  modelCancelLocation: () => Promise<void>
  visionRuntime?: (action: 'status' | 'check' | 'install' | 'cancel') => Promise<VisionRuntime | undefined>
  modelAdapters: () => Promise<GpuAdapter[] | undefined>
  modelList: () => Promise<{
    catalog: ModelInfo[]
    states: ModelState[]
    initial: ModelId[]
    initialMode?: ModelPlan['tier'] | 'custom' | 'skip' | 'choose'
    plans: ModelPlan[]
  }>
  modelInstall: (ids: ModelId[], proxy: boolean) => Promise<ModelState[]>
  modelCancel: (id: ModelId) => Promise<void>
  modelRemove: (id: ModelId) => Promise<ModelState | undefined>
  modelImportFolder: () => Promise<{ imported: number; failed: number; skipped: number } | undefined>
  modelImport: (id: ModelId) => Promise<ModelState | undefined>
  onModelEvent: (fn: (state: ModelState) => void) => () => void
  inference(input: NoisePacket16 & {
    requestId: string
    task: 'denoise'
    variant: 'denoise' | 'drunet'
    gpu: boolean
    strength: number
  }, preferred?: string, sampling?: boolean): Promise<Omit<InferenceResult<'denoise'>, 'rgba'> & { rgb16: Uint16Array }>
  inference<T extends VisionTask>(input: {
    requestId?: string
    task: T
    width: number
    height: number
    rgba: Uint8ClampedArray
    gpu: boolean
    strength?: number
    strengthMap?: StrengthMap
    rect?: PixelRect
    denoiseWindow?: DenoiseWindow
    variant?: ModelId
    points?: readonly ObjectPoint[]
  }, preferred?: string, sampling?: boolean): Promise<InferenceResult<T>>
  onDetailProgress: (fn: (event: { done: number; total: number; requestId?: string }) => void) => () => void
  inferenceStop: (requestId?: string) => Promise<void>
}
