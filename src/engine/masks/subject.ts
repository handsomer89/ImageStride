import { pack, sampleMap, unpack, type Raster } from './raster.ts'
import { regionWeights } from './semantic.ts'
import { resolveSubjectEdges } from './subjectEdges.ts'

const unit = (x: number) => Math.min(1, Math.max(0, x))
const ramp = (x: number, lo: number, hi: number) => unit((x - lo) / (hi - lo))

// Distance to the nearest crossing, in either direction. Restrict the more
// expensive colour estimates to a narrow band around the semantic contour.
function distanceToEdge(alpha: Uint8Array, w: number) {
  const d = new Uint8Array(alpha.length).fill(255)
  function visit(i: number, j: number) {
    const cost = alpha[i] >= 128 === alpha[j] >= 128 ? d[j] + 1 : 1
    if (cost < d[i]) d[i] = cost
  }
  for (let i = 0; i < d.length; i++) {
    if (i % w) visit(i, i - 1)
    if (i >= w) visit(i, i - w)
  }
  for (let i = d.length - 1; i >= 0; i--) {
    if ((i + 1) % w) visit(i, i + 1)
    if (i + w < d.length) visit(i, i + w)
  }
  return d
}

// Preserve connected details extending beyond the low-resolution person map
// (a veil, bouquet, ribbons). Reject only isolated flecks lacking any support.
function removeSpecks(matte: Uint8Array, person: Uint8Array, w: number, h: number) {
  const seen = new Uint8Array(matte.length)
  const queue = new Uint32Array(matte.length)
  for (let i = 0; i < matte.length; i++) {
    if (seen[i] || matte[i] < 24) continue
    queue[0] = i
    seen[i] = 1
    let count = 1,
      supported = false
    for (let k = 0; k < count; k++) {
      const j = queue[k]
      if (person[j] >= 96) supported = true
      const x = j % w,
        y = Math.floor(j / w)
      for (let v = Math.max(0, y - 1); v <= Math.min(h - 1, y + 1); v++)
        for (let u = Math.max(0, x - 1); u <= Math.min(w - 1, x + 1); u++) {
          const p = v * w + u
          if (!seen[p] && matte[p] >= 24) {
            seen[p] = 1
            queue[count++] = p
          }
        }
    }
    if (!supported && count <= Math.max(8, matte.length / 200))
      for (let k = 0; k < count; k++) matte[queue[k]] = 0
  }
  // A very weak decoder haze can connect separate islands. Retain a soft
  // fringe only where it touches an actual contour, including thin strands.
  for (let i = 0; i < matte.length; i++) {
    if (!matte[i] || matte[i] >= 24 || person[i] >= 96) continue
    const x = i % w,
      y = Math.floor(i / w)
    let near = false
    for (let v = Math.max(0, y - 2); v <= Math.min(h - 1, y + 2) && !near; v++)
      for (let u = Math.max(0, x - 2); u <= Math.min(w - 1, x + 2); u++)
        if (matte[v * w + u] >= 24) near = true
    if (!near) matte[i] = 0
  }
}

function resample(bytes: Uint8Array, map: Raster, width: number, height: number) {
  const at = sampleMap(bytes, map.w, map.h, width, height)
  const out = new Uint8Array(width * height)
  for (let i = 0, y = 0; y < height; y++) for (let x = 0; x < width; x++) out[i++] = Math.round(at(x, y))
  return out
}

// Combine only automatic, photo-aligned maps. User strokes are applied later
// and are never filtered or filled. A weak or unrelated secondary map cannot
// delete a detected person or force a full-frame foreground.
export function subjectMatte(image: ImageData, semantic: Raster, fine?: Raster): Raster {
  const { width: w, height: h, data: rgb } = image
  if (semantic.planes !== 2 || (fine && fine.planes !== 1) || rgb.length !== w * h * 4)
    throw Error('人物蒙版与照片不匹配')
  const person = resample(regionWeights(semantic, 62), semantic, w, h)
  const primary = fine && resample(unpack(fine), fine, w, h)
  if (primary && fine) {
    let inside = 0,
      overlap = 0,
      precise = 0
    for (let i = 0; i < person.length; i++) {
      if (primary[i] > 192) precise++
      if (person[i] > 192) {
        inside++
        if (primary[i] > 192) overlap++
      }
    }
    if (!inside || inside > person.length * 0.975 || overlap < Math.min(inside, precise) * 0.32) return fine
  }

  const edge = distanceToEdge(person, w)
  const radius = Math.max(2, Math.round(Math.min(w, h) / 85))
  const out = new Uint8Array(person.length)
  const inner = Math.ceil(radius * 0.65)
  const outer = Math.ceil(radius * 0.33)
  const distances = [1, 2, 4, 7, 11, 16, 23, 32, 45, 64, 90].filter((n) => n <= radius * 8)
  // Remove sensor noise from colour *measurements* only. Neither original
  // pixels nor hair alpha are blurred. Wider sampling also reaches across
  // uncertain patches between overlapping people.
  const colour = (x: number, y: number, c: number) => {
    const i = (y * w + x) * 4 + c
    if (!x || !y || x === w - 1 || y === h - 1) return rgb[i]
    return (4 * rgb[i] + rgb[i - 4] + rgb[i + 4] + rgb[i - w * 4] + rgb[i + w * 4]) / 8
  }
  for (let y = 0, i = 0; y < h; y++)
    for (let x = 0; x < w; x++, i++) {
      const p = person[i],
        a = primary?.[i] ?? 0
      if (p >= 230 && edge[i] > radius) {
        out[i] = 255
        continue
      }
      if (a >= 250 || (!a && p < 32 && edge[i] > outer)) {
        out[i] = a
        continue
      }

      // Compare with nearby foreground/background samples from the same
      // source. A spatial penalty discourages jumping across a narrow gap.
      const red = colour(x, y, 0),
        green = colour(x, y, 1),
        blue = colour(x, y, 2)
      let fg = -1,
        bg = -1,
        df = Infinity,
        db = Infinity
      for (const r of distances) {
        if (r * r > Math.max(df, db)) break
        for (let v = y - r; v <= y + r; v += r) {
          if (v < 0 || v >= h) continue
          for (let u = x - r; u <= x + r; u += r) {
            if (u < 0 || u >= w || (x === u && y === v)) continue
            const j = v * w + u,
              q = j * 4
            const front = person[j] > 225 && (edge[j] >= inner || (primary?.[j] ?? 0) > 245)
            const back = person[j] < 30 && edge[j] >= outer && (primary?.[j] ?? 0) < 16
            if ((!front && !back) || rgb[q + 3] < 245) continue
            const score =
              (colour(u, v, 0) - red) ** 2 +
              (colour(u, v, 1) - green) ** 2 +
              (colour(u, v, 2) - blue) ** 2 +
              (x - u) ** 2 +
              (y - v) ** 2
            if (front && score < df) {
              fg = q
              df = score
            } else if (back && score < db) {
              bg = q
              db = score
            }
          }
        }
      }
      let alpha = ramp(p, 32, 224)
      let detail = a
      if (fg >= 0 && bg >= 0) {
        let contrast = 0,
          projection = 0
        for (let c = 0; c < 3; c++) {
          const back = colour((bg / 4) % w, Math.floor(bg / 4 / w), c)
          const axis = colour((fg / 4) % w, Math.floor(fg / 4 / w), c) - back
          contrast += axis * axis
          projection += (colour(x, y, c) - back) * axis
        }
        // In flat regions rely on the classifier. Along a distinct edge,
        // project onto the local foreground/background colour line.
        const confidence = ramp(contrast, 14 ** 2, 40 ** 2)
        const coverage = ramp(projection / Math.max(1, contrast), 0.12, 0.88)
        alpha += confidence * (coverage - alpha)
        // Suppress translucent islands matching the old background. Require
        // both semantic and colour evidence before touching a fine strand.
        if (p < 48 && a < 210 && db < df && coverage < 0.4)
          detail *= 1 - confidence * (1 - ramp(coverage, 0.08, 0.4)) * (1 - ramp(p, 30, 48))
      }
      out[i] = Math.round(Math.max(detail, alpha * 255))
    }
  resolveSubjectEdges(image, person, primary, out)
  removeSpecks(out, person, w, h)
  return pack(w, h, 1, out)
}
