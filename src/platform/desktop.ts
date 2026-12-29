import type { CameraInfo } from '../engine/develop/settings'
import type { ModelBridge } from './modelTypes'
import type { GenerationBridge } from './generation'
import type { Library } from '../core/model'

export type Source = { id: string; name: string; raw: boolean; camera?: CameraInfo; folderName?: string }
export type PhotoInfo = { bytes?: number; camera?: CameraInfo; lens?: string; taken?: string }
export type MemoryProfile = 'auto' | 'compact' | 'standard'
export type RawCacheState = { enabled: boolean; limitMiB: number; retained?: boolean }
type DiagnosticEvent =
  | 'renderer.error' | 'renderer.rejection' | 'app.failed'
  | 'import.start' | 'import.done' | 'import.failed' | 'export.start' | 'export.done' | 'export.failed'
  | 'preview.failed' | 'preview.limited' | 'vision.done' | 'vision.failed'
  | 'precision.preview' | 'precision.output' | 'precision.failed' | 'precision.limited'
type DiagnosticFields = {
  code?: string
  backend?: 'CPU' | 'WebGL' | 'WebGPU'
  fallback?: boolean
  model?: string
  count?: number
  failed?: number
  ms?: number
  megapixels?: number
  reason?: string
  noise?: 'classic' | 'neural' | 'combined'
  cancelled?: boolean
  format?: string
}

export type DiagnosticAction = 'status' | 'view' | 'enable' | 'disable' | 'clear' | 'export' | 'issues'
export type DiagnosticState = {
  verboseUntil: number
  degraded: boolean
  events?: string[]
  summary?: string[]
  result?: 'saved' | 'canceled' | 'failed'
}
export type LocateResult =
  | { status: 'cancelled' }
  | { status: 'failed'; message: string }
  | { status: 'ok'; originals: number; photos: number; skipped: number; verified: boolean }
export type DesktopBridge = ModelBridge & {
  platform?: string
  setLanguage?: (lang: import('../i18n/index').Language) => Promise<void>
  updates?: import('./updates').UpdateBridge
  diagnosticEvent?: (name: DiagnosticEvent, fields?: DiagnosticFields) => void
  diagnostics?: (action?: DiagnosticAction) => Promise<DiagnosticState>
  moveInspector: () => Promise<boolean>
  projectPage: () => Promise<void>
  openHelp: () => Promise<void>
  hubPage: () => Promise<void>
  hubRead: (request: import('../core/hub').HubRequest) => Promise<import('../core/hub').HubResult>
  hubSources: (change?: import('../core/hubSources').HubChange) => Promise<import('../core/hubSources').HubSources>
  hubStats: (request: import('../core/hubSources').HubStatsRequest) => Promise<import('../core/hubSources').HubStats>
  generation: GenerationBridge
  version: string
  cameraInfo: (id: string) => Promise<CameraInfo | undefined>
  rawCache: (enabled?: boolean) => Promise<RawCacheState>
  rawIndex: (id: string) => Promise<{
    width: number
    height: number
    png: ArrayBuffer
    camera?: CameraInfo
  } | undefined>
  photoInfo: (id: string) => Promise<PhotoInfo>
  compact: boolean
  limitDetail?: boolean
  memoryProfile: MemoryProfile
  previewMemory: () => Promise<{ ramGiB: number; availableGiB: number }>
  resizeRawCache?: (bytes: number) => Promise<void>
  setMemoryProfile: (profile: MemoryProfile) => Promise<MemoryProfile>
  exportOwner?: (id?: string, ids?: string[]) => Promise<void>
  prepareExport?: (id: string | null, limit: number) => Promise<void>
  cachedExportRaws?: (requests: { id: string; fbdd: number; recover: boolean }[]) => Promise<string[]>
  recordExports?: (id: string, ids: string[]) => Promise<void>
  project?: (action: string, args?: {
    id?: string; name?: string; photos?: Library['projects'][number]['photos']; value?: string | boolean
    presetRevision?: string
  }) => Promise<{
    snapshot?: Library; info?: Library['projectFiles']; summaries?: Library['projects']
    draft?: { name: string; directory: string }; directory?: string; backedUp?: boolean
  } | undefined>
  onProject?: (handler: (key: string) => void) => () => void
  load: (view?: 'workspace') => Promise<Library | undefined>
  storeLayerMaster: (png: Uint8Array) => Promise<{ id: string; width: number; height: number }>
  loadLayerMaster: (id: string) => Promise<Uint8Array>
  onMigration?: (handler: (done: number, total: number) => void) => () => void
  savePresets?: (change: import('./assets').ChangePacket) => Promise<string>
  saveDelta?: (change: import('./assets').ChangePacket) => Promise<string>
  save: (library: Library) => Promise<void>
  pickSources: (folder: boolean) => Promise<Source[]>
  dropped: (files: File[]) => Promise<Source[] | { projectKey: string }>
  revealPhoto: (id: string) => Promise<void>
  originalAvailable?: (id: string, exportOnly?: boolean) => Promise<boolean>
  locate: (id: string, folder?: boolean) => Promise<LocateResult>
  discard?: (ids: string[]) => Promise<void>
  copy: (id: string) => Promise<string>
  pickExportFolder: () => Promise<string | null>
  writePart?: (part:
    | { op: 'open'; folder: string; name: string; size: number }
    | { op: 'append'; id: string; bytes: Uint8Array }
    | { op: 'abort' | 'finish'; id: string }) => Promise<string>
  writeExport: (folder: string, name: string, bytes: Uint8Array) => Promise<string>
  revealExport: (folder: string) => Promise<void>
  onOpen: (handler: (photos: Source[]) => void) => () => void
  onClose: (handler: () => void) => () => void
  ready: () => void
  finishClose: (accept: boolean) => void
}

export const desktop = (window as Window & { imageStride?: DesktopBridge }).imageStride
