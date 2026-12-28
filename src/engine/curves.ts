import { byte, orderedPoints, curveLut, type CurvePoint } from './curveSpline.ts'
import { lumaCurve, mapLinearLuma } from './luma.ts'
import { fromDisplay, prepareTransfer } from './srgb.ts'
export { orderedPoints, identity, curveLut, floatCurve, type CurvePoint } from './curveSpline.ts'

export type Channel = 'rgb' | 'luma' | 'red' | 'green' | 'blue'
export type Curves = Partial<Record<Channel, CurvePoint[]>>

export const channels: Channel[] = ['rgb', 'luma', 'red', 'green', 'blue']

// Byte-domain curve composition is unchanged for all existing photos.
// The Luma stage receives the already colour-corrected RGB triplet.
function composedCurves(curves: Curves) {
  const master = curveLut(curves.rgb)
  return [curves.red, curves.green, curves.blue].map((points) => {
    if (!points?.length) return master
    const single = curveLut(points)
    return master.map((value) => single[value])
  })
}

// Source and conventional curves are already byte-domain here. Decode
// each of the 256 possible outputs only once, including for WebGL upload.
export function linearCurves(curves: Curves) {
  prepareTransfer()
  return composedCurves(curves).map(c => Float32Array.from(c, fromDisplay))
}

export function applyCurves(input: ImageData, curves: Curves): ImageData {
  if (!channels.some((channel) => curves[channel]?.length)) return input
  const tone = lumaCurve(curves.luma)
  const [red, green, blue] = tone ? linearCurves(curves) : composedCurves(curves)
  if (!tone && red.every((v, i) => v === i && green[i] === i && blue[i] === i)) return input
  const output = new ImageData(input.width, input.height)
  const data = output.data
  data.set(input.data)
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue
    const r = red[data[i]], g = green[data[i + 1]], b = blue[data[i + 2]]
    if (tone) mapLinearLuma(tone, r, g, b, data, i)
    else {
      data[i] = r
      data[i + 1] = g
      data[i + 2] = b
    }
  }
  return output
}

export function scaledCurves(curves: Curves | undefined, percent: number): Curves | undefined {
  if (!curves || percent <= 0) return undefined
  if (percent >= 100) return curves
  const scaled: Curves = {}
  for (const channel of channels) {
    const points = curves[channel]
    if (!points?.length) continue
    const nodes = orderedPoints(points)
    const [x0, y0] = nodes[0]
    const [x1, y1] = nodes[nodes.length - 1]
    if (x0 > 0) nodes.unshift([0, y0])
    if (x1 < 255) nodes.push([255, y1])
    scaled[channel] = nodes.map(([x, y]) => [x, byte(x + ((y - x) * percent) / 100)])
  }
  return Object.keys(scaled).length ? scaled : undefined
}
