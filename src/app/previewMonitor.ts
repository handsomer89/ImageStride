import { memoryMonitor } from '../engine/previewMemory'
import { desktop } from '../platform/desktop'

export const monitor = desktop?.previewMemory && memoryMonitor(desktop.previewMemory)
