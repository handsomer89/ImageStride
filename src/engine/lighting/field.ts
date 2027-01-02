import type { Rgb16 } from '../precision/surface.ts'
import { sampleMap } from '../masks/raster.ts'
import type { Landmarks } from '../portrait/types.ts'
import { type Light, type LightTarget, type LightingEdit } from './settings.ts'
import { shadowRecovery, scene, type Exposure } from './illumination.ts'
import {
  grid,
  clamp,
  smooth,
  estimateRelief,
  castShadows,
  reliefDepth,
  mapReader,
  faceSurface,
  type FaceField,
  type Grid,
  type Reader,
  type Relief,
} from './surface.ts'

export type Layer = { light: Float32Array; plane: number; mask?: Reader }
type Surface = Grid & { shape?: Relief; scale: number; face?: FaceField; read?: Reader; frame?: Exposure }

function colour(light: Light) {
  const value = parseInt(light.color.slice(1), 16)
  const t = light.temperature / 100
  return {
    red: ((value >> 16) / 255) * (1 + t * (t < 0 ? 0.79 : 0.38)),
    green: (((value >> 8) & 255) / 255) * (1 - 0.19 * Math.abs(t)),
    blue: ((value & 255) / 255) * (1 - t * (t > 0 ? 0.82 : 0.46)),
  }
}

// Taps for the inward silhouette. Only proximal geometry contributes rim light.
function rimTaps(w: number, h: number, dx: number, dy: number) {
  const taps: { x: number; y: number; offset: number; distance: number }[] = []
  const edge = Math.max(w, h)
  for (const fraction of [0.002, 0.005, 0.009, 0.014, 0.019, 0.025, 0.033, 0.045, 0.059, 0.071]) {
    const distance = Math.max(1, fraction * edge)
    const x = Math.sign(dx) * Math.floor(Math.abs(dx) * distance + 0.50000001)
    const y = Math.sign(dy) * Math.floor(Math.abs(dy) * distance + 0.50000001)
    if (Math.abs(x) >= w || Math.abs(y) >= h || taps.some((p) => p.x === x && p.y === y)) continue
    taps.push({ x, y, offset: y * w + x, distance: x * dx + y * dy })
  }
  return taps
}

function draw(layer: Layer, light: Light, surface: Surface, opacity: number) {
  const { width: w, height: h, scale, shape, face, frame, read } = surface
  const kind = light.kind,
    soft = light.softness / 100
  const power = (light.intensity / 100) * opacity
  const { red, green, blue } = colour(light)
  const result = layer.light,
    n = layer.plane
  const angle = (light.angle * Math.PI) / 180,
    elevation = (light.elevation * Math.PI) / 180
  const dirX = Math.cos(angle),
    dirY = Math.sin(angle)
  const side = Math.cos(elevation),
    front = Math.sin(elevation)
  const lx = side * dirX,
    ly = side * dirY
  const radius = (0.72 * Math.hypot(w, h) * light.radius) / 100
  const cx = light.x * w,
    cy = light.y * h
  const feather = 1 / Math.max(0.025, soft * 0.95)
  const spread = 0.16 + soft * 0.69
  const shadow = light.shadows / 100
  // A frontal light casts almost no geometric shadow on a flat image.
  // Vary how much it lifts dark tones (fill) or reaches the edges (flash).
  const contrast = (light.shadows - (light.shadowBase ?? light.shadows)) / 100
  const fillLift = 1.2 - contrast
  const flashFalloff = 2 ** (1 + 2 * contrast)
  const rim = kind === 'rim'
  const depth = !!shape && scale > 0
  const cast = depth && !rim && kind !== 'soften' && shadow > 0 && light.elevation < 89
  const shadeMap = cast ? castShadows(shape, scale, angle, elevation, soft) : undefined
  const taps = rim ? rimTaps(w, h, dirX, dirY) : []
  const recovery =
    kind === 'soften' && frame
      ? shadowRecovery(
          frame,
          light.softness,
          read,
          depth ? shape.z : undefined,
          scale / (0.31 * Math.max(w, h)),
        )
      : undefined
  const reach = Math.max(2, Math.max(w, h) * (0.014 + 0.058 * soft))
  const halfLight = 1 / Math.sqrt(2 + 2 * front)
  for (let y = 0, i = 0; y < h; y++)
    for (let x = 0; x < w; x++, i++) {
      const z = depth ? shape.z[i] : 0.5
      // Keep the brightest point on the chosen centre while allowing the
      // projected strip or window to bend along the estimated surface.
      const shift = kind === 'window' || kind === 'beam' ? (z - 0.5) * scale * 0.54 : 0
      const u = (x + 0.5 - cx - lx * shift) / radius,
        v = (y + 0.5 - cy - ly * shift) / radius
      const along = u * dirX + v * dirY,
        across = v * dirX - u * dirY
      const r2 =
        kind === 'beam'
          ? along * along * 0.043 + across * across * 4.7
          : kind === 'window'
            ? Math.max(along * along * 1.38, across * across)
            : u * u + v * v
      if (r2 >= 1) continue
      // The falloff is continuous for both hard and soft lights.
      const fall = smooth((1 - Math.sqrt(r2)) * feather) / (1 + r2 * 0.22)
      let ev = 0
      if (recovery) ev = recovery[i] * 1.25
      else {
        let nx = depth ? shape.dx[i] * scale : 0
        let ny = depth ? shape.dy[i] * scale : 0
        if (face) {
          const f = depth ? 0.63 : 1
          nx = nx * 0.68 + face.dx[i] * f
          ny = ny * 0.68 + face.dy[i] * f
        }
        const nz = 1 / Math.sqrt(1 + nx * nx + ny * ny)
        nx *= nz
        ny *= nz
        const facing = nx * dirX + ny * dirY
        const incidence = facing * side + nz * front
        const occlusion = shadeMap?.[i] ?? 0
        const diffuse = clamp((incidence + spread) / (1 + spread))
        const grad = Math.max(0.22, 1 + 0.57 * side * along)
        const visibility = 1 - shadow * occlusion
        const direct = diffuse * visibility * grad
        const shade = shadow * (1 - visibility * diffuse)
        if (kind === 'fill') {
          const dark = 1 - Math.sqrt(frame!.luma[i])
          ev = direct * (0.77 + fillLift * dark) + 0.1 * dark - 0.12 * shade
        } else if (kind === 'flash') {
          const specular = Math.max(0, (incidence + nz) * halfLight) ** (28 - 16 * soft)
          const near = depth ? 0.47 + z * 1.03 : 1
          ev = (near * (1.46 * direct + 0.58 * specular * visibility)) / (1 + flashFalloff * r2) - shade * 0.4
        } else if (kind === 'window') {
          // A projected four-pane gobo. Penumbra increases with distance from
          // the virtual frame. Gradual transitions avoid single-pixel hard bars.
          const edge = 0.016 + soft * (0.17 + 0.08 * (1 - z))
          const open = (s: number) => 0.14 + 0.86 * smooth((Math.abs(s) - 0.03) / edge)
          const lightness = open(along) * open(across)
          ev = direct * 1.95 * lightness - 0.61 * shade - 0.24 * (1 - lightness)
        } else if (kind === 'beam') {
          ev = direct * 2.24 - 0.73 * shade
        } else if (kind === 'spot') {
          ev = (direct * 1.88) / (1 + r2 * 1.43) - 0.58 * shade
        } else if (rim) {
          let contour = 0
          // Sample the inward part of the silhouette. No bloom is added
          // outside a matte, and occluding objects cannot light the far side.
          const here = read?.(x, y) ?? 1
          for (let j = 0; j < taps.length; j++) {
            const step = taps[j]
            if (step.distance > reach) break
            const qx = x + step.x,
              qy = y + step.y
            if (qx < 0 || qx >= w || qy < 0 || qy >= h) break
            const next = i + step.offset
            const boundary = read ? Math.max(0, here - read(qx, qy)) : 0
            const change = depth
              ? ((z - shape.z[next]) * scale) / Math.max(1, reach * 0.56)
              : read
                ? 0
                : Math.abs(frame!.luma[i] - frame!.luma[next]) * 1.34
            const falloff = 1 - step.distance / (reach + 1)
            contour = Math.max(contour, smooth(Math.max(change, boundary)) * falloff)
          }
          const grazing = Math.max(0, facing) * Math.sqrt(Math.max(0, 1 - nz * nz))
          ev = (1.6 * contour + 1.75 * grazing) * (0.24 + side * 0.76)
        } else ev = 1.27 * direct - 0.81 * shade
      }
      const correction = power * fall * ev
      result[i] += correction * red
      result[i + n] += correction * green
      result[i + 2 * n] += correction * blue
    }
}

function inverted(read: Reader): Reader {
  return (x, y) => 1 - read(x, y)
}
function normalize(read: Reader): Reader {
  return (x, y) => read(x, y) / 255
}

export function lightingFields(
  input: ImageData | Rgb16,
  settings: LightingEdit,
  landmarks?: Landmarks,
  inverse?: Float32Array,
) {
  const proxy = grid(input.width, input.height)
  const { width: w, height: h } = proxy
  const layers = new Map<LightTarget, Layer>()
  const n = w * h
  const shape = settings.useDepth && settings.depth ? estimateRelief(settings.depth, proxy) : undefined
  const scale = shape ? reliefDepth(w, h, settings.relief) : 0
  let faces: FaceField | undefined
  let subject: Reader | undefined, subjectFull: Reader | undefined
  let frame: Exposure | undefined
  for (const light of settings.lights) {
    if (!light.enabled || !light.intensity) continue
    let layer = layers.get(light.target),
      read: Reader | undefined,
      mask: Reader | undefined
    if (light.target === 'subject' || light.target === 'background') {
      if (!settings.matte) continue
      subject ??= normalize(mapReader(settings.matte, proxy))
      subjectFull ??= normalize(mapReader(settings.matte, input))
      read = light.target === 'subject' ? subject : inverted(subject)
      mask = light.target === 'subject' ? subjectFull : inverted(subjectFull)
    } else if (light.target === 'faces') {
      if (!landmarks?.faces.length) continue
      faces ??= faceSurface(proxy, landmarks.faces)
      const coverage = faces.mask
      read = (x, y) => coverage[y * w + x] / 255
      if (!layer) mask = normalize(sampleMap(coverage, w, h, input.width, input.height))
    }
    if (!layer) {
      layer = { light: new Float32Array(n * 3), plane: n, mask }
      layers.set(light.target, layer)
    }
    if (
      light.kind === 'fill' ||
      light.kind === 'soften' ||
      (light.kind === 'rim' && (!shape || scale === 0) && !read)
    )
      frame ??= scene(input, proxy, inverse)
    draw(
      layer,
      light,
      { ...proxy, scale, shape, frame, read, face: light.target === 'faces' ? faces : undefined },
      settings.strength / 100,
    )
  }
  return { ...proxy, layers: [...layers.values()] }
}
