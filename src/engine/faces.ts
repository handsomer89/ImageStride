import cascadeUrl from '../../third_party/pico/facefinder.bin?url&inline'

/** 中心点按图片宽高归一化。正方形检测框的边长以图片宽度为单位。 */
export type Face = { x: number; y: number; size: number }
type Hit = Face & { score: number }

// pico v3 模型和版权声明见 third_party/pico。Vite 在开发和离线版本中均内嵌该文件。
const bytes = Int8Array.from(atob(cascadeUrl.split(',')[1]), (c) => c.charCodeAt(0))
const model = new Float32Array(bytes.buffer)
const header = new DataView(bytes.buffer)
const depth = header.getUint32(8, true)
const treeCount = header.getUint32(12, true)
const treeLength = 2 << depth

// 旋转取样点，无需旋转照片。小幅倾斜时仍能比较双眼、鼻翼等位置。
function samplingOffsets(angle: number) {
  const sin = Math.sin(angle),
    cos = Math.cos(angle)
  const offsets = new Int16Array(bytes.length)
  for (let i = 16; i < bytes.length; i += 2) {
    offsets[i] = Math.round(bytes[i] * cos + bytes[i + 1] * sin)
    offsets[i + 1] = Math.round(bytes[i + 1] * cos - bytes[i] * sin)
  }
  return offsets
}
const orientations = [0, -Math.PI / 9, Math.PI / 9].map(samplingOffsets)

// 每棵树依次存储强度比较的两组 (dy, dx)、叶子分值与一个提前退出阈值。
function scoreWindow(gray: Uint8Array, stride: number, center: number, size: number, offsets: Int16Array) {
  let score = 0
  for (let index = 0; index < treeCount; index++) {
    const tree = 4 + treeLength * index
    let node = 1
    for (let level = 0; level < depth; level++) {
      const i = (tree + node - 1) * 4
      const a = center + ((offsets[i] * size) >> 8) * stride + ((offsets[i + 1] * size) >> 8)
      const b = center + ((offsets[i + 2] * size) >> 8) * stride + ((offsets[i + 3] * size) >> 8)
      node = node * 2 + Number(gray[a] <= gray[b])
    }
    score += model[tree + node - 1]
    if (score <= model[tree + treeLength - 1]) return 0
  }
  return score - model[model.length - 1]
}

function grayscale(image: ImageData, width: number, height: number, pad: number) {
  const stride = width + 2 * pad
  const pixels = new Uint8Array(stride * (height + 2 * pad))
  const sx = image.width / width,
    sy = image.height / height
  const src = image.data
  for (let y = 0; y < height; y++) {
    const row = Math.floor((y + 0.5) * sy) * image.width
    const dest = (pad + y) * stride
    for (let x = 0; x < width; x++) {
      const i = (row + Math.floor((x + 0.5) * sx)) * 4
      pixels[dest + pad + x] = (((77 * src[i] + 150 * src[i + 1] + 29 * src[i + 2]) >> 8) * src[i + 3]) / 255
    }
    // 延伸边缘，让检测窗口可以跨出原图，覆盖近景和画面边缘的人脸。
    pixels.fill(pixels[dest + pad], dest, dest + pad)
    pixels.fill(pixels[dest + pad + width - 1], dest + pad + width, dest + stride)
  }
  const bottom = (height + pad - 1) * stride
  for (let i = 0; i < pad; i++) {
    pixels.copyWithin(i * stride, pad * stride, (pad + 1) * stride)
    pixels.copyWithin(bottom + (i + 1) * stride, bottom, bottom + stride)
  }
  return pixels
}

function groupHits(hits: Hit[], width: number, height: number) {
  const faces: Face[] = []
  const visited = new Set<Hit>()
  hits.sort((a, b) => b.score - a.score)
  for (const seed of hits) {
    if (visited.has(seed)) continue
    let sx = 0,
      sy = 0,
      size = 0,
      total = 0,
      count = 0
    for (const hit of hits) {
      if (visited.has(hit)) continue
      const radius = Math.min(seed.size, hit.size) * 0.4
      if (Math.abs(hit.x - seed.x) > radius || Math.abs(hit.y - seed.y) > radius) continue
      visited.add(hit)
      count++
      total += hit.score
      sx += hit.x * hit.score
      sy += hit.y * hit.score
      size += hit.size * hit.score
    }
    if (count < 3 || total < 6) continue
    faces.push({ x: sx / total / width, y: sy / total / height, size: size / total / width })
  }
  return faces.sort((a, b) => a.x - b.x)
}

/** 仅在本机定位正面人脸，不判断身份，也不跨图匹配人物。 */
export function detectFaces(image: ImageData): Face[] {
  const scale = Math.min(1, 560 / Math.max(image.width, image.height))
  const width = Math.round(image.width * scale),
    height = Math.round(image.height * scale)
  const shortSide = Math.min(width, height)
  if (shortSide < 24) return []
  const pad = Math.ceil(shortSide * 0.65)
  const gray = grayscale(image, width, height, pad)
  const stride = width + 2 * pad
  const hits: Hit[] = []
  for (let side = Math.max(26, shortSide * 0.095); side <= shortSide * 1.4; side *= 1.15) {
    const size = Math.round(side)
    const margin = Math.ceil(side * 0.2)
    const step = Math.max(2, Math.round(side * 0.1))
    for (let y = margin; y < height - margin; y += step) {
      for (let x = margin; x < width - margin; x += step) {
        const center = (y + pad) * stride + x + pad
        for (const offsets of orientations) {
          const score = scoreWindow(gray, stride, center, size, offsets)
          if (score > 0) hits.push({ x, y, size, score })
        }
      }
    }
  }
  return groupHits(hits, width, height)
}
