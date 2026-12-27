import type { Crop, Photo } from '../../core/model.ts'
import { renderLayers, type Layer } from '../layers.ts'

// A registered image belongs to a specific photo. Keep its blend mode,
// opacity and position in the stack. Artwork and watermarks remain separate.
export function sceneLayers(layers?: Layer[]) {
  return (
    layers?.filter(
      (layer) => layer.kind === 'image' && !!layer.photoFrame && layer.visible && layer.opacity > 0,
    ) ?? []
  )
}

export function scenePhoto(photo: Photo) {
  return { ...photo, edit: { ...photo.edit, layers: sceneLayers(photo.edit.layers) } }
}

export function checkScene(layers: Layer[]) {
  for (const layer of layers) {
    const frame = layer.photoFrame
    const a = frame?.area
    if (
      !frame ||
      !a ||
      ![a.x, a.y, a.w, a.h, layer.x, layer.y, layer.size, layer.rotation].every(Number.isFinite) ||
      !Number.isInteger(frame.turns) ||
      frame.turns < 0 ||
      frame.turns > 3 ||
      a.w <= 0 ||
      a.h <= 0 ||
      layer.size <= 0 ||
      a.x < -1e-7 ||
      a.y < -1e-7 ||
      a.x + a.w > 1 + 1e-7 ||
      a.y + a.h > 1 + 1e-7
    )
      throw Error('贴合图层「' + layer.name + '」的位置无效，请先隐藏或移除该层。')
  }
}

// The editor may own both arguments. cropCanvas returns the original when
// uncropped, and a new canvas otherwise. Composite at the same point as the
// normal exporter, after the crop, without painting on the cached original.
export function sceneInput(
  image: HTMLCanvasElement,
  cropped: HTMLCanvasElement,
  crop: Crop | null,
  layers: Layer[],
) {
  if (!layers.length) return { view: cropped, local: { image, crop } }
  let owned = cropped
  if (cropped === image) {
    owned = document.createElement('canvas')
    owned.width = image.width
    owned.height = image.height
    owned.getContext('2d')!.drawImage(image, 0, 0)
  }
  const view = renderLayers(owned, layers, crop)
  // The larger crop still contains the full processed preview. Local Qwen
  // sampling must use it, and must not apply the crop a second time.
  return { view, local: { image: view, crop: null } }
}
