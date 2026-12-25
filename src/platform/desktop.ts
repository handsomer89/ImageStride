import type { Library } from '../core/model'

export type Source = { id: string; name: string; raw: boolean }
export type DesktopBridge = {
  version: string
  compact: boolean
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
