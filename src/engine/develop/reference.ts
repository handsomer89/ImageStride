import { estimateNoise, measuredNoise, type NoiseMeasurement } from './meter.ts'
import { hasNoise, type DevelopSettings } from './settings.ts'

// Only the two measured values survive the draw. The preview owns neither
// the decoded bitmap nor an extra full-resolution or cropped copy.
const sources = new WeakMap<HTMLCanvasElement, { fbdd?: number; noise?: NoiseMeasurement }>()

export function noiseWindows(width: number, height: number, rotation = 0, mirror = false) {
  const turn = ((rotation % 4) + 4) % 4
  const w = turn % 2 ? height : width
  const h = turn % 2 ? width : height
  const patchW = Math.min(96, w - (w % 2))
  const patchH = Math.min(96, h - (h % 2))
  if (!patchW || !patchH) return []
  const columns = Math.min(3, Math.floor(w / patchW))
  const rows = Math.min(3, Math.floor(h / patchH))
  const windows = []
  for (let j = 0; j < rows; j++) {
    const y = Math.floor(((j + 0.5) * h) / rows - patchH / 2)
    for (let i = 0; i < columns; i++) {
      const left = Math.floor(((i + 0.5) * w) / columns - patchW / 2)
      const x = mirror ? w - left - patchW : left
      // Invert the orientation used by sourceFor, including odd-sized frames.
      const [sx, sy] =
        turn === 1
          ? [y, height - x - patchW]
          : turn === 2
            ? [width - x - patchW, height - y - patchH]
            : turn === 3
              ? [width - y - patchH, x]
              : [x, y]
      const sw = turn % 2 ? patchH : patchW
      const sh = turn % 2 ? patchW : patchH
      windows.push({ sx, sy, sw, sh, dx: i * sw, dy: j * sh })
    }
  }
  return windows
}

function sample(source: HTMLCanvasElement | ImageBitmap, rotation = 0, mirror = false): NoiseMeasurement {
  const windows = noiseWindows(source.width, source.height, rotation, mirror)
  const last = windows.at(-1)
  if (!last) return { y: 0, color: 0 }
  const atlas = document.createElement('canvas')
  atlas.width = last.dx + last.sw
  atlas.height = last.dy + last.sh
  const ctx = atlas.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingEnabled = false
  // The absolute 2×2 diagonal response is invariant under quarter turns
  // and reflection. Even patch sizes keep each group inside a single tile.
  for (const { sx, sy, sw, sh, dx, dy } of windows) ctx.drawImage(source, sx, sy, sw, sh, dx, dy, sw, sh)
  return estimateNoise(ctx.getImageData(0, 0, atlas.width, atlas.height))
}

export function rememberSourceNoise(
  target: HTMLCanvasElement,
  image: ImageBitmap,
  rotation = 0,
  mirror = false,
  fbdd = 0,
) {
  sources.set(target, { fbdd })
  if (
    target.width === (rotation % 2 ? image.height : image.width) &&
    target.height === (rotation % 2 ? image.width : image.height)
  )
    return
  try {
    sources.set(target, { fbdd, noise: sample(image, rotation, mirror) })
  } catch {
    // The photo must still open if an optional readback failed. The next
    // manual request can then measure the available preview instead.
  }
}

// A high-depth worker measures the actual decoder output before making
// proxies. Keep only two scalars and the decode variant on the canvas.
const precise = new WeakSet<HTMLCanvasElement>()
export function rememberLinearNoise(target: HTMLCanvasElement, noise: NoiseMeasurement, fbdd: number) {
  precise.add(target)
  sources.set(target, { fbdd, noise })
}
export const hasLinearNoise = (target: HTMLCanvasElement) => precise.has(target)

export function matchesDecode(source: HTMLCanvasElement, fbdd: number) {
  const level = sources.get(source)?.fbdd
  return level === undefined || level === fbdd
}

export function noiseMeasurement(source: HTMLCanvasElement) {
  const record = sources.get(source) ?? {}
  if (!record.noise) {
    record.noise = sample(source)
    sources.set(source, record)
  }
  return record.noise
}

export function classicFor(source: HTMLCanvasElement, settings: DevelopSettings, iso?: number) {
  const next = { ...settings, neural: 0 }
  return hasNoise(settings) || settings.blotches ? next : measuredNoise(noiseMeasurement(source), next, iso)
}
