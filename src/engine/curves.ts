export type CurvePoint = [number, number]
export type Channel = 'rgb' | 'red' | 'green' | 'blue'
export type Curves = Partial<Record<Channel, CurvePoint[]>>

export const channels: Channel[] = ['rgb', 'red', 'green', 'blue']
export const identity: CurvePoint[] = [
  [0, 0],
  [255, 255],
]
const byte = (n: number) => Math.max(0, Math.min(255, Math.round(n)))

// Keep the last value for duplicate inputs from a saved preset. The editor
// constrains each point to the interval between its two neighbours.
export function orderedPoints(points?: CurvePoint[]): CurvePoint[] {
  const values = new Map<number, number>()
  for (const point of points ?? []) {
    if (Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1]))
      values.set(byte(point[0]), byte(point[1]))
  }
  return values.size < 2 ? identity : [...values].sort(([a], [b]) => a - b)
}

// Monotone cubic Hermite interpolation. Adjacent secants of opposite signs
// produce a horizontal tangent, so a peak or plateau cannot overshoot.
export function curveLut(points?: CurvePoint[]) {
  return fillCurve(points, new Uint8Array(256), 1)
}

// Keep the same knots and tangents for both renderers. The coordinates saved
// in a preset are in 0…255 units, even when sampling the spline at 16 bits.
export function floatCurve(points?: CurvePoint[]) {
  return fillCurve(points, new Float32Array(65536), 257)
}

function fillCurve<T extends Uint8Array | Float32Array>(points: CurvePoint[] | undefined, table: T, step: number) {
  const nodes = orderedPoints(points)
  const last = nodes.length - 1
  const spans = nodes.slice(1).map(([x], i) => x - nodes[i][0])
  const slopes = spans.map((h, i) => (nodes[i + 1][1] - nodes[i][1]) / h)
  const tangent = nodes.map((_, i) => {
    if (i === 0) return slopes[0]
    if (i === last) return slopes[last - 1]
    const a = slopes[i - 1],
      b = slopes[i]
    if (a * b <= 0) return 0
    const wa = 2 * spans[i] + spans[i - 1]
    const wb = spans[i] + 2 * spans[i - 1]
    return (wa + wb) / (wa / a + wb / b)
  })
  table.fill(nodes[0][1], 0, step * nodes[0][0])
  table.fill(nodes[last][1], step * nodes[last][0])
  for (let i = 0; i < last; i++) {
    const [x, y] = nodes[i]
    const span = spans[i]
    const dy = nodes[i + 1][1] - y
    const a = span * tangent[i]
    const b = span * tangent[i + 1]
    for (let j = 0; j < span * step; j++) {
      const t = j / (span * step)
      const value = y + t * (a + t * (3 * dy - 2 * a - b + t * (a + b - 2 * dy)))
      table[x * step + j] = step === 1 ? byte(value) : value
    }
  }
  return table
}

export function applyCurves(input: ImageData, curves: Curves): ImageData {
  if (!channels.some((channel) => curves[channel]?.length)) return input
  // Evaluate the master first, then each channel. Compose once per image.
  const master = curveLut(curves.rgb)
  const [red, green, blue] = [curves.red, curves.green, curves.blue].map((points) => {
    if (!points?.length) return master
    const single = curveLut(points)
    return master.map((value) => single[value])
  })
  if (red.every((v, i) => v === i && green[i] === i && blue[i] === i)) return input
  const output = new ImageData(input.width, input.height)
  const data = output.data
  data.set(input.data)
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue
    data[i] = red[data[i]]
    data[i + 1] = green[data[i + 1]]
    data[i + 2] = blue[data[i + 2]]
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
