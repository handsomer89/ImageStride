import { pack, unpack, transformMap } from './raster.ts'
import { paint, type BrushStroke } from './brush.ts'
import { transformBackgroundImage } from './backgroundMaster.ts'
import type { BackgroundEdit, BackgroundSettings } from './backdrop'
import type { MatteQuality } from './cutout.ts'

export type { MatteQuality } from './cutout.ts'
export type BackdropConfig = BackgroundSettings & { quality: MatteQuality }
export type PhotoBackdrop = BackgroundEdit & BackdropConfig
export function backdropConfig(layer: PhotoBackdrop): BackdropConfig {
  const { quality, mode, color, second, angle, edge, softness, clean, blur } = layer
  const config: BackdropConfig = { quality, mode, color, second, angle, edge, softness, clean, blur }
  if (mode === 'image') {
    const { imageFit, imageScale, imageX, imageY } = layer
    return { ...config, imageFit, imageScale, imageX, imageY }
  }
  return config
}
export function withoutImage(layer: PhotoBackdrop): PhotoBackdrop {
  return { ...backdropConfig({ ...layer, mode: 'solid' }), matte: layer.matte }
}
export function paintMatte(layer: PhotoBackdrop, stroke: BrushStroke) {
  const { w, h } = layer.matte
  return { ...layer, matte: pack(w, h, 1, paint(unpack(layer.matte).slice(), w, h, stroke)) }
}
export function transformBackdrop(layer: PhotoBackdrop, rotate: boolean) {
  const angle = rotate ? layer.angle + 90 : -layer.angle
  const transformed = {
    ...layer,
    angle: ((angle + 540) % 360) - 180,
    matte: transformMap(layer.matte, rotate),
  }
  if (layer.image) {
    const { imageX = 0, imageY = 0 } = layer
    transformed.image = transformBackgroundImage(layer.image, rotate)
    transformed.imageX = (rotate ? -imageY : -imageX) || 0
    transformed.imageY = rotate ? imageX : imageY
  }
  return transformed
}
