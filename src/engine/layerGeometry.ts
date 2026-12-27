import type { Crop } from '../core/model'
import type { Layer } from './layers'

type Point = { x: number; y: number }
const full: Crop = { x: 0, y: 0, w: 1, h: 1 }

// The raster covers the crop in effect when this photo-specific layer was
// made. Store that rectangle in uncropped photo coordinates. Subsequent crops
// change only the viewport. A turn or mirror moves the rectangle itself.
export type PhotoFrame = { area: Crop; turns: number; mirrored: boolean }
export const photoFrame = (crop: Crop | null): PhotoFrame => ({
  area: { ...(crop ?? full) },
  turns: 0,
  mirrored: false,
})
export const transferable = (layer: Layer) => !layer.photoFrame

export function transformRectangle(c: Crop, rotate: boolean): Crop {
  return rotate ? { x: 1 - c.h - c.y, y: c.x, w: c.h, h: c.w } : { ...c, x: 1 - c.w - c.x }
}

// Orientation maps the original layer pixels by mirror, then clockwise turns.
// A horizontal reflection negates both accumulated and manual rotations.
export function transformImageLayer(layer: Layer, rotate: boolean): Layer {
  const frame = layer.photoFrame
  if (!frame) return layer
  return {
    ...layer,
    x: rotate ? 1 - layer.y : 1 - layer.x,
    y: rotate ? layer.x : layer.y,
    rotation: rotate || !layer.rotation ? layer.rotation : -layer.rotation,
    photoFrame: {
      area: transformRectangle(frame.area, rotate),
      turns: (rotate ? frame.turns + 1 : 4 - frame.turns) % 4,
      mirrored: rotate ? frame.mirrored : !frame.mirrored,
    },
  }
}

// Convert a pointer from the current crop to the percentage coordinates used
// by the layer controls. Ordinary artwork stays relative to the final canvas.
export function layerPoint(layer: Layer, p: Point, crop: Crop | null) {
  const area = layer.photoFrame?.area
  if (!area) return p
  const view = crop ?? full
  return {
    x: (view.x + p.x * view.w - area.x) / area.w,
    y: (view.y + p.y * view.h - area.y) / area.h,
  }
}

export type Geometry = Point & { w: number; h: number; angle: number; mirrored: boolean }
export function imageGeometry(
  layer: Layer,
  width: number,
  height: number,
  aspect: number,
  crop: Crop | null,
): Geometry {
  const frame = layer.photoFrame
  if (!frame) {
    const w = width * layer.size
    return {
      x: width * layer.x,
      y: height * layer.y,
      w,
      h: w / aspect,
      angle: layer.rotation,
      mirrored: false,
    }
  }
  const { area, turns, mirrored } = frame
  const view = crop ?? full
  const sx = width / view.w,
    sy = height / view.h
  const w = area.w * sx * layer.size,
    h = area.h * sy * layer.size
  // Align both edges exactly. Mask and inference resolutions can be rounded
  // independently, so using the raster's aspect here would shift the matte.
  return {
    x: (area.x + area.w * layer.x - view.x) * sx,
    y: (area.y + area.h * layer.y - view.y) * sy,
    w: turns % 2 ? h : w,
    h: turns % 2 ? w : h,
    angle: layer.rotation + turns * 90,
    mirrored,
  }
}

export function localPixel(box: Geometry, x: number, y: number): Point | undefined {
  const angle = (box.angle * Math.PI) / 180
  const c = Math.cos(angle),
    s = Math.sin(angle)
  const dx = x - box.x,
    dy = y - box.y
  const u = (dx * c + dy * s) * (box.mirrored ? -1 : 1)
  const v = dy * c - dx * s
  if (Math.abs(u) > box.w / 2 || Math.abs(v) > box.h / 2) return
  return { x: u / box.w + 0.5, y: v / box.h + 0.5 }
}
