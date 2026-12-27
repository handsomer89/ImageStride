import type { PixelRect } from '../../../src/platform/modelTypes'
import type { NoiseModel } from '../../../src/engine/develop/settings'
import type { readPreview } from './preview.mjs'

type Progress = (done: number, total: number) => void
export function exportWindows(
  width: number,
  height: number,
  compact: boolean,
): { rect: PixelRect; box: PixelRect; tiles: number }[]
export function streamDenoise(
  canvas: HTMLCanvasElement,
  model: NoiseModel,
  compact: boolean,
  runPacket: (
    packet: ReturnType<typeof readPreview>,
    rect: PixelRect,
    progress?: Progress,
  ) => Promise<ImageData>,
  options?: { signal?: AbortSignal; progress?: Progress },
): Promise<void>
