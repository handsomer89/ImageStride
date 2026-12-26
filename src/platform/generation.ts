import type { Source } from './desktop'

export type Variant = 'turbo' | 'turbo4' | 'standard'
export type ComponentId = Variant | 'text' | 'text4' | 'vae'
export type JobStage =
  | 'checking'
  | 'runtime'
  | 'autoencoder'
  | 'encoder'
  | 'conditioning'
  | 'diffusion'
  | 'sampling'
  | 'decoding'
export type RunEvent = {
  id: string
  stage: JobStage
  device?: string
  step?: number
  steps?: number
  elapsed?: number
}
export type Weight = {
  id: ComponentId
  file: string
  name: string
  bytes: number
  sha256: string
  state: 'missing' | 'available' | 'checking' | 'downloading' | 'ready' | 'error'
  received: number
  localBytes?: number
  partialBytes?: number
  origin?: 'external' | 'local'
  source?: string
  error?: string
}
export type PerformanceProfile = 'auto' | 'economy' | 'balanced' | 'fast'
export type GenerationState = {
  hardware: { ramGiB: number; availableGiB: number; vramGiB?: number; gpu?: string }
  performance: PerformanceProfile
  plan: {
    id: Exclude<PerformanceProfile, 'auto'>
    compact: boolean
    resolution: 512 | 768 | 1024
    cache: { mode: 'cpu' | 'gpu' | 'off'; idleMs: number; reserveMiB: number }
    reason: string
    recommendInt4: boolean
  }
  cache: {
    mode: 'off' | 'cpu' | 'gpu'
    busy: boolean
    resident: boolean
    expiresAt?: number
    variant?: Variant
  }
  variant: Variant
  external: string | null
  int4Folder?: string | null
  runtime?: { root: string; version?: string }
  compact: boolean
  busy: boolean
  canCancel: boolean
  running: boolean
  files: Weight[]
}
export type GenerationAction =
  | 'int4Folder'
  | 'detachInt4'
  | 'status'
  | 'runtime'
  | 'library'
  | 'prefer'
  | 'download'
  | 'verify'
  | 'cancel'
  | 'disconnect'
  | 'release'
export type RemovalAction = 'remove' | 'clearPartial'
export type Frame = { width: number; height: number; rgba: Uint8Array }
export type Request = {
  id: string
  provider: 'qwen-image-2.1'
  variant: Variant
  frames: Frame[]
  width: number
  height: number
  seed: number
  steps: number
  cfg: number
  prompt: string
  negative: string
  compact: boolean
}
export type Reuse = { process: boolean; encoder: boolean; diffusion: boolean; vae: boolean }
export type Result = Frame & { device: string; elapsed: number; peakMiB: number; reused?: Reuse }
export type GenerationBridge = {
  configure: (profile: PerformanceProfile) => Promise<GenerationState>
  models: (
    ...args:
      | [
          action: GenerationAction,
          variant?: Variant,
          allowProxy?: boolean,
          approved?: Partial<Record<ComponentId, number>>,
        ]
      | [action: RemovalAction, component: ComponentId]
  ) => Promise<GenerationState>
  run: (request: Request) => Promise<Result>
  cancel: (id: string) => Promise<void>
  adopt: (png: Uint8Array) => Promise<Source>
  onState: (fn: (data: GenerationState) => void) => () => void
  onProgress: (fn: (data: RunEvent) => void) => () => void
}
