const fields = new Set(['task', 'requestId', 'rgba', 'width', 'height', 'gpu', 'points'])
const unit = (v) => Number.isFinite(v) && v >= 0 && v <= 1

function validPoints(points) {
  if (
    !Array.isArray(points) ||
    !points.length ||
    points.length > 24 ||
    Object.keys(points).length !== points.length
  )
    return false
  let foreground = false
  for (let i = 0; i < points.length; i++) {
    const p = points[i]
    if (
      !Object.hasOwn(points, i) ||
      !p ||
      Object.getPrototypeOf(p) !== Object.prototype ||
      Object.keys(p).length !== 3 ||
      !Object.hasOwn(p, 'x') ||
      !Object.hasOwn(p, 'y') ||
      !Object.hasOwn(p, 'positive') ||
      !unit(p.x) ||
      !unit(p.y) ||
      typeof p.positive !== 'boolean'
    )
      return false
    foreground ||= p.positive
  }
  return foreground
}

function validObjectRequest(input) {
  const { width, height, rgba, points, gpu } = input
  return (
    Object.getPrototypeOf(input) === Object.prototype &&
    Object.keys(input).every((k) => fields.has(k)) &&
    typeof gpu === 'boolean' &&
    [width, height].every((n) => Number.isInteger(n) && n >= 1 && n <= 1024) &&
    (rgba instanceof Uint8ClampedArray || rgba instanceof Uint8Array) &&
    rgba.buffer instanceof ArrayBuffer &&
    !rgba.byteOffset &&
    rgba.byteLength === width * height * 4 &&
    rgba.buffer.byteLength === rgba.byteLength &&
    validPoints(points)
  )
}
module.exports = { validObjectRequest, validPoints }
