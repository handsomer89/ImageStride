export type CurvePoint = [number, number]
export const identity: CurvePoint[] = [
  [0, 0],
  [255, 255],
]
export const byte = (n: number) => Math.max(0, Math.min(255, Math.round(n)))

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

// Draw the same spline without quantizing the graph to an 8-bit staircase.
export function plotCurve(points?: CurvePoint[]) {
  return fillCurve(points, new Float32Array(256), 1)
}

// Keep the same knots and tangents for both renderers. The coordinates saved
// in a preset are in 0…255 units, even when sampling the spline at 16 bits.
export function floatCurve(points?: CurvePoint[]) {
  return fillCurve(points, new Float32Array(65536), 257)
}

function fillCurve<T extends Uint8Array | Float32Array>(points: CurvePoint[] | undefined, table: T, step: number) {
  const bytes = table instanceof Uint8Array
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
      table[x * step + j] = bytes ? byte(value) : value
    }
  }
  return table
}
