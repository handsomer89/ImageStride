import type { TileScratch } from './noise.ts'
import { runTile, type TileJob } from './noiseParallel.ts'

const scratch: TileScratch = {}
self.onmessage = ({ data }: MessageEvent<TileJob>) => {
  const pixels = runTile(data, scratch)
  self.postMessage(pixels, { transfer: [pixels.buffer] })
}
