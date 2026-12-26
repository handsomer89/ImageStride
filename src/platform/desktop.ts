import type { CameraInfo } from '../engine/develop/settings'
import type { ModelBridge } from './modelTypes'
import type { Library } from '../core/model'

export type Source = { id: string; name: string; raw: boolean; camera?: CameraInfo }
export type MemoryProfile = 'auto' | 'compact' | 'standard'
export type DesktopBridge = ModelBridge & {
  version: string
  cameraInfo: (id: string) => Promise<CameraInfo | undefined>
  compact: boolean
  memoryProfile: MemoryProfile
  setMemoryProfile: (profile: MemoryProfile) => Promise<MemoryProfile>
  load: () => Promise<Library | undefined>
  save: (library: Library) => Promise<void>
  pickSources: (folder: boolean) => Promise<Source[]>
  dropped: (files: File[]) => Promise<Source[]>
  revealPhoto: (id: string) => Promise<void>
  locate: (id: string) => Promise<boolean>
  copy: (id: string) => Promise<string>
  pickExportFolder: () => Promise<string | null>
  writeExport: (folder: string, name: string, bytes: Uint8Array) => Promise<string>
  revealExport: (folder: string) => Promise<void>
  onOpen: (handler: (photos: Source[]) => void) => () => void
  onClose: (handler: () => void) => () => void
  ready: () => void
  finishClose: (accept: boolean) => void
}

export const desktop = (window as Window & { imageStride?: DesktopBridge }).imageStride
