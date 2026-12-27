// Full photographic plates have no intended transparency. Work on the
// model's straight RGBA bytes before canvas premultiplication or upscaling.
// A nearly solid plate (e.g. 204 throughout) already has usable RGB.
const solid = 192
const unknown = 255
const incomplete = '生成的背景存在大面积透明缺口，请重新生成完整场景。'

export function prepareBackdrop(data: Uint8ClampedArray, width: number, height: number): void {
  const size = width * height
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    data.length !== size * 4
  )
    throw Error('生成背景尺寸不匹配')

  let gaps = 0
  let minimum = 255
  for (let p = 3; p < data.length; p += 4) {
    minimum = Math.min(minimum, data[p])
    if (data[p] < solid) gaps++
  }
  if (minimum === 255) return
  if (gaps === size) throw Error('没有生成可用的实色背景，请重新生成完整场景。')
  if (gaps) {
    // Limit both the total repair area and the distance from a real sample.
    // A large hole on an otherwise complete plate cannot be filled safely.
    if (gaps * 2 > size || gaps > Math.max(4, size / 8)) throw Error(incomplete)
    repair(data, width, height, gaps)
  }
  for (let p = 3; p < data.length; p += 4) data[p] = 255
}

function repair(data: Uint8ClampedArray, width: number, height: number, gaps: number) {
  const size = width * height
  const reach = Math.max(2, Math.min(24, Math.ceil(Math.min(width, height) / 48)))
  const depth = new Uint8Array(size)
  const order = new Uint32Array(gaps)
  let count = 0
  for (let i = 0, p = 3; i < size; i++, p += 4) {
    if (data[p] >= solid) continue
    const x = i % width
    if (
      (x > 0 && data[p - 4] >= solid) ||
      (x + 1 < width && data[p + 4] >= solid) ||
      (i >= width && data[p - width * 4] >= solid) ||
      (i + width < size && data[p + width * 4] >= solid)
    ) {
      depth[i] = 1
      order[count++] = i
    } else depth[i] = unknown
  }
  function visit(i: number, distance: number) {
    if (depth[i] !== unknown) return
    depth[i] = distance
    order[count++] = i
  }
  // Discover every ring before modifying the caller's buffer. Errors leave
  // even the near-opaque samples untouched.
  for (let k = 0; k < count; k++) {
    const i = order[k]
    const d = depth[i] + 1
    if (d > reach) break
    const x = i % width
    if (x > 0) visit(i - 1, d)
    if (x + 1 < width) visit(i + 1, d)
    if (i >= width) visit(i - width, d)
    if (i + width < size) visit(i + width, d)
  }
  if (count !== gaps) throw Error(incomplete)

  // A 1:2:1 kernel initially sees only earlier rings, never RGB hidden
  // beneath an untrusted alpha. A final symmetric pass softens the joins
  // between wavefronts without blurring any of the original scene.
  function sample(i: number, before: number, out: Uint8ClampedArray, offset: number) {
    const x = i % width
    const y = Math.floor(i / width)
    let weight = 0,
      r = 0,
      g = 0,
      b = 0
    for (let v = Math.max(y - 1, 0); v <= Math.min(y + 1, height - 1); v++) {
      for (let u = Math.max(x - 1, 0); u <= Math.min(x + 1, width - 1); u++) {
        const j = v * width + u
        if (depth[j] >= before) continue
        const w = (x === u ? 2 : 1) * (y === v ? 2 : 1)
        weight += w
        r += w * data[j * 4]
        g += w * data[j * 4 + 1]
        b += w * data[j * 4 + 2]
      }
    }
    out[offset] = r / weight
    out[offset + 1] = g / weight
    out[offset + 2] = b / weight
  }
  for (const i of order) sample(i, depth[i], data, i * 4)
  const smooth = new Uint8ClampedArray(gaps * 3)
  for (let k = 0; k < gaps; k++) sample(order[k], unknown, smooth, k * 3)
  for (let k = 0; k < gaps; k++) {
    const p = order[k] * 4
    data[p] = smooth[k * 3]
    data[p + 1] = smooth[k * 3 + 1]
    data[p + 2] = smooth[k * 3 + 2]
  }
}
