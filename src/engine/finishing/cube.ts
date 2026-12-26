import { applyFinish, hasFinish, type FinishSettings } from './index.ts'

export type CubeSize = 17 | 33

// A 33³ LUT samples fractional byte coordinates. Evaluate all eight nearest
// RGB lattice corners through the unmodified CPU pipeline and interpolate
// their *output*. Rounding each input first would shift even a neutral ramp.
function axis(size: CubeSize) {
  return Array.from({ length: size }, (_, index) => {
    const exact = (255 * index) / (size - 1)
    const lo = Math.floor(exact)
    return { values: [lo, Math.ceil(exact)], fraction: exact - lo }
  })
}

export function finishCube(settings: FinishSettings, size: CubeSize = 33) {
  if (size !== 17 && size !== 33) throw Error('仅支持 17 阶或 33 阶 LUT')
  if (!hasFinish(settings)) throw Error('请先启用并调整后调色参数')
  const knots = axis(size)
  const source = new ImageData(size * 8, size * size)
  let i = 0
  for (const b of knots)
    for (const g of knots)
      for (const r of knots) {
        for (const blue of b.values)
          for (const green of g.values)
            for (const red of r.values) {
              source.data[i++] = red
              source.data[i++] = green
              source.data[i++] = blue
              source.data[i++] = 255
            }
      }
  const data = applyFinish(source, settings).data
  const lines = [
    'TITLE "ImageStride Finish ' + size + '"',
    '# sRGB - finishing adjustments only',
    'LUT_3D_SIZE ' + size,
    'DOMAIN_MIN 0 0 0',
    'DOMAIN_MAX 1 1 1',
  ]
  const mix = (a: number, b: number, t: number) => a + (b - a) * t
  const row = (j: number, t: number) => mix(data[j], data[j + 4], t)
  const plane = (j: number, x: number, y: number) => mix(row(j, x), row(j + 8, x), y)
  const sample = (j: number, x: number, y: number, z: number) =>
    (mix(plane(j, x, y), plane(j + 16, x, y), z) / 255).toFixed(7)
  i = 0
  for (const { fraction: z } of knots)
    for (const { fraction: y } of knots)
      for (const { fraction: x } of knots) {
        lines.push(sample(i, x, y, z) + ' ' + sample(i + 1, x, y, z) + ' ' + sample(i + 2, x, y, z))
        i += 32
      }
  return lines.join('\n') + '\n'
}
