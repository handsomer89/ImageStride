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
export type ModelState = {
  id: ModelId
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
export type VisionTask = 'faces' | 'matte' | 'blemish' | 'tone' | 'detail'
export type InferenceResult<T extends VisionTask> = {
  backend: 'DirectML' | 'CPU'
  ms: number
  fallback: boolean
} & (T extends 'faces'
  ? { boxes: FaceBox[] }
  : T extends 'detail'
    ? { rgba: Uint8ClampedArray; tiles: number; width: number; height: number }
    : T extends 'tone'
      ? { blend: Float32Array }
      : T extends 'matte'
        ? { mask: Uint8ClampedArray }
        : { mask: Uint8Array; rgba: Uint8ClampedArray; tiles: number })
export type ModelBridge = {
  modelList: () => Promise<{ catalog: ModelInfo[]; states: ModelState[]; initial: ModelId[] }>
  modelInstall: (ids: ModelId[], proxy: boolean) => Promise<ModelState[]>
  modelCancel: (id: ModelId) => Promise<void>
  modelRemove: (id: ModelId) => Promise<ModelState | undefined>
  modelImportFolder: () => Promise<{ imported: number; failed: number; skipped: number } | undefined>
  modelImport: (id: ModelId) => Promise<ModelState | undefined>
  onModelEvent: (fn: (state: ModelState) => void) => () => void
  inference: <T extends VisionTask>(input: {
    task: T
    width: number
    height: number
    rgba: Uint8ClampedArray
    gpu: boolean
    strength?: number
    strengthMap?: StrengthMap
  }) => Promise<InferenceResult<T>>
  onDetailProgress: (fn: (event: { done: number; total: number }) => void) => () => void
  inferenceStop: () => Promise<void>
}
