import type { DenoiseWindow, PixelRect } from '../../../src/platform/modelTypes'
import type { NoiseModel } from '../../../src/engine/develop/settings'

export function readPreview(
  full: HTMLCanvasElement,
  rect: PixelRect,
  model: NoiseModel,
  compact: boolean,
  signal?: AbortSignal,
): { image: ImageData; denoiseWindow: DenoiseWindow }
export function invalidateNoise(canvas: HTMLCanvasElement): void
export function networkCapable(width: number, height: number): boolean
