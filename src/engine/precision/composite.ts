import type { Layer } from '../layers.ts'
import type { Rgb16 } from './surface.ts'

export type LayerPatch = { x: number; y: number; patch: ImageData; blend: Layer['blend'] }
const modes = new Set(['source-over', 'multiply', 'screen', 'overlay', 'soft-light', 'hard-light',
  'darken', 'lighten', 'difference', 'luminosity'])

export function validLayer(layer: Layer) {
  return ['text', 'image'].includes(layer.kind) && modes.has(layer.blend) &&
    Number.isFinite(layer.opacity) && layer.opacity >= 0 && layer.opacity <= 1 &&
    [layer.x, layer.y, layer.size, layer.rotation].every(Number.isFinite)
}

function combine(mode: Layer['blend'], b: number, s: number) {
  switch (mode) {
    case 'source-over': return s
    case 'multiply': return b * s
    case 'screen': return b + s - b * s
    case 'overlay': return b <= .5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s)
    case 'hard-light': return s <= .5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s)
    case 'soft-light': {
      const d = b <= .25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b)
      return s <= .5 ? b - (1 - 2 * s) * b * (1 - b) : b + (2 * s - 1) * (d - b)
    }
    case 'darken': return Math.min(b, s)
    case 'lighten': return Math.max(b, s)
    case 'difference': return Math.abs(b - s)
    default: throw Error('图层混合模式不支持')
  }
}

// W3C compositing in the same display sRGB domain as Canvas. Only the
// overlay is an RGBA8 asset. The photograph never passes through a canvas.
export function blendLayer(image: Rgb16, { x, y, patch, blend }: LayerPatch) {
  const { data, width, height } = patch
  if (!modes.has(blend) || x < 0 || y < 0 || x + width > image.width || y + height > image.height ||
    data.length !== width * height * 4) throw Error('图层尺寸无效')
  const rgb = image.data, b = new Float32Array(3), s = new Float32Array(3)
  const lum = (v: Float32Array) => v[0] * .3 + v[1] * .59 + v[2] * .11
  for (let row = 0, i = 0; row < height; row++) {
    let j = 3 * ((row + y) * image.width + x)
    for (let col = 0; col < width; col++, i += 4, j += 3) {
      if (!data[i + 3]) continue
      const alpha = data[i + 3] / 255
      for (let c = 0; c < 3; c++) {
        b[c] = rgb[j + c] / 65535
        s[c] = data[i + c] / 255
      }
      if (blend === 'luminosity') {
        const target = lum(s), original = lum(b)
        const lo = original - Math.min(b[0], b[1], b[2]), hi = Math.max(b[0], b[1], b[2]) - original
        const gain = lo > target ? target / lo : hi > 1 - target ? (1 - target) / hi : 1
        for (let c = 0; c < 3; c++) s[c] = target + (b[c] - original) * gain
      } else {
        for (let c = 0; c < 3; c++) s[c] = combine(blend, b[c], s[c])
      }
      for (let c = 0; c < 3; c++) {
        const v = b[c] + alpha * (s[c] - b[c])
        rgb[j + c] = Math.round(Math.max(0, Math.min(1, v)) * 65535)
      }
    }
  }
}
