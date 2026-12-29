import type { Crop } from '../core/model'
import type { LayerMaster } from './layerMasters.ts'
import { imageGeometry, localPixel, type PhotoFrame } from './layerGeometry.ts'

/** By default positions refer to the cropped canvas. Scene layers retain their own source frame. */
export type Layer = {
  id: string
  kind: 'text' | 'image'
  name: string
  text: string
  src?: string
  master?: LayerMaster
  photoFrame?: PhotoFrame
  x: number
  y: number
  size: number
  opacity: number
  visible: boolean
  color: string
  font: string
  bold: boolean
  shadow?: boolean
  rotation: number
  blend: GlobalCompositeOperation
}

export const fonts = {
  'Microsoft YaHei': '微软雅黑',
  SimSun: '宋体',
  KaiTi: '楷体',
  Arial: 'Arial',
  Georgia: 'Georgia',
  'Courier New': 'Courier New',
}

export function createLayer(kind: Layer['kind']): Layer {
  return {
    id: crypto.randomUUID(),
    kind,
    name: kind === 'text' ? '文字' : '图片',
    text: kind === 'text' ? 'ImageStride' : '',
    x: 0.5,
    y: 0.5,
    size: kind === 'text' ? 0.064 : 0.3,
    opacity: 1,
    visible: true,
    color: '#ffffff',
    font: 'Microsoft YaHei',
    bold: false,
    shadow: kind === 'text',
    rotation: 0,
    blend: 'source-over',
  }
}

export function duplicateLayer(layer: Layer): Layer {
  const clone = {
    ...layer,
    id: crypto.randomUUID(),
    name: layer.name + ' 副本',
    x: layer.photoFrame ? layer.x : layer.x + (layer.x > 0.95 ? -0.04 : 0.04),
    y: layer.photoFrame ? layer.y : layer.y + (layer.y > 0.95 ? -0.04 : 0.04),
  }
  return reuseLayerImage(layer, clone)
}

const decodedImages = new WeakMap<Layer, HTMLImageElement>()
const recentImages = new Map<string, HTMLImageElement>()
const pendingImages = new Map<string, Promise<HTMLImageElement>>()

// Position, visibility and opacity edits produce new immutable layer objects.
// Retain their decoded source even after eviction from the small recent cache.
export function reuseLayerImage(previous: Layer, next: Layer) {
  if (previous.kind === 'image' && next.kind === 'image' && previous.src === next.src) {
    const decoded = decodedImages.get(previous)
    if (decoded) decodedImages.set(next, decoded)
  }
  return next
}

function imageFor(layer: Layer) {
  const image = decodedImages.get(layer) || (layer.src && recentImages.get(layer.src))
  if (image) decodedImages.set(layer, image)
  return image || undefined
}

// The project supplies raster data only. Never dereference an external resource.
export function validLayerImage(src: string | undefined): src is string {
  return !!src && /^data:image\/(?:webp|png|jpeg);base64,/.test(src)
}

let imageBudget = 96 * 1024 ** 2
export function resizeLayerCache(bytes: number) {
  imageBudget = bytes
  // Only evict secondary lookups. A prepared layer can still paint in the
  // same tick, even if a foreground render forced a trim during decode.
  let used = 0
  let count = 0
  for (const [key, image] of [...recentImages].reverse()) {
    const size = (image.naturalWidth || 0) * (image.naturalHeight || 0) * 4
    if (!bytes || used + size > bytes || count >= 8) recentImages.delete(key)
    else {
      used += size
      count++
    }
  }
}

async function loadImage(src: string) {
  const img = new Image()
  img.src = src
  await img.decode()
  recentImages.set(src, img)
  // Keep a small secondary cache for immutable copies made by the slider tools.
  resizeLayerCache(imageBudget)
  return img
}

/** Await for a visible preview or before export, then render synchronously. */
export async function prepareLayers(layers: Layer[] = []) {
  const results = await Promise.allSettled(
    layers.map(async (layer) => {
      if (layer.kind !== 'image' || !layer.visible || !layer.opacity || imageFor(layer)) return
      const src = layer.src
      if (!validLayerImage(src)) throw new Error('图片图层缺少本地图像')
      if (!pendingImages.has(src))
        pendingImages.set(
          src,
          loadImage(src).finally(() => pendingImages.delete(src)),
        )
      decodedImages.set(layer, await pendingImages.get(src)!)
    }),
  )
  // A damaged layer must still fail export, but let other decodes finish so
  // the preview fallback can paint every usable layer in a single pass.
  const failed = results.findIndex((result) => result.status === 'rejected')
  if (failed >= 0) {
    const name = layers[failed].name || '图片'
    throw new Error('无法读取图片图层「' + name + '」，请隐藏或更换该图层后重试')
  }
}

// Hidden images are deliberately skipped when reopening a project. Only defer
// a frame if an image has just become visible. Never paint a stale revision
// after a later undo, draft update or switch to a different photograph.
export function paintWhenReady(layers: Layer[] | undefined, paint: () => void) {
  if (!layers?.some((l) => l.kind === 'image' && l.visible && l.opacity && !imageFor(l))) {
    paint()
    return
  }
  let live = true
  const draw = () => {
    if (live) paint()
  }
  void prepareLayers(layers).then(draw, () => {
    if (!live) return
    console.warn('图片图层读取失败，预览仅显示可用图层。')
    draw()
  })
  return () => {
    live = false
  }
}

// Small layers and display proxies retain a portable PNG with full alpha.
// Larger original grids are stored separately by saveImageLayer.
export async function generatedLayerImage(transparent: HTMLCanvasElement, name: string) {
  if (
    transparent.width * transparent.height > 2560000 ||
    Math.max(transparent.width, transparent.height) > 2048
  )
    throw Error('生成图层尺寸过大，请降低生成分辨率')
  const src = await new Promise<string>((resolve, reject) => {
    transparent.toBlob((blob) => {
      if (!blob) {
        reject(Error('无法保存透明图层'))
        return
      }
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(reader.error ?? Error('生成图层读取失败'))
      reader.readAsDataURL(blob)
    }, 'image/png')
  })
  const layer = { ...createLayer('image'), name, src }
  await prepareLayers([layer])
  return layer
}

/** Only keep a bounded local rendition, never the full-resolution imported file. */
export async function importLayerImage(file: File) {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error('请选择 PNG、JPEG 或 WebP 图片')
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')!
    let scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height))
    const layer = createLayer('image')
    layer.name = file.name.replace(/\.[^.]*$/, '') || '图片'
    do {
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      layer.src = canvas.toDataURL('image/webp', 0.94)
      scale *= 0.75
    } while (layer.src.length > 192 * 1024)
    await prepareLayers([layer])
    return layer
  } finally {
    bitmap.close()
  }
}

function textFont(layer: Layer, width: number) {
  const family = Object.hasOwn(fonts, layer.font) ? layer.font : 'Microsoft YaHei'
  return (layer.bold ? 'bold ' : '') + layer.size * width + 'px "' + family + '", sans-serif'
}

function layerBox(
  ctx: CanvasRenderingContext2D,
  layer: Layer,
  width: number,
  height: number,
  crop: Crop | null,
) {
  const size = layer.size * width
  if (layer.kind === 'image') {
    const img = imageFor(layer)
    if (!img) return
    return { ...imageGeometry(layer, width, height, img.naturalWidth / img.naturalHeight, crop), img }
  }
  const lines = layer.text.split('\n')
  ctx.font = textFont(layer, width)
  const lineHeight = size * 1.25
  const w = Math.max(...lines.map((line) => ctx.measureText(line).width))
  return {
    x: layer.x * width,
    y: layer.y * height,
    angle: layer.rotation,
    mirrored: false,
    w,
    h: lineHeight * lines.length,
    lines,
    lineHeight,
  }
}

/** Returns the frontmost visible layer at normalized (x, y). */
export function hitLayer(
  layers: Layer[],
  x: number,
  y: number,
  width: number,
  height: number,
  crop: Crop | null = null,
) {
  const surface = document.createElement('canvas')
  surface.width = surface.height = 1
  const ctx = surface.getContext('2d', { willReadFrequently: true })!
  for (let i = layers.length - 1; i >= 0; i--) {
    const layer = layers[i]
    if (!layer.visible || !layer.opacity) continue
    const box = layerBox(ctx, layer, width, height, crop)
    if (!box) continue
    const p = localPixel(box, x * width, y * height)
    if (!p) continue
    if ('img' in box) {
      const u = Math.min(box.img.naturalWidth - 1, Math.floor(p.x * box.img.naturalWidth))
      const v = Math.min(box.img.naturalHeight - 1, Math.floor(p.y * box.img.naturalHeight))
      ctx.clearRect(0, 0, 1, 1)
      ctx.drawImage(box.img, u, v, 1, 1, 0, 0, 1, 1)
      if (ctx.getImageData(0, 0, 1, 1).data[3] < 8) continue
    }
    return layer
  }
}

type LayerWindow = { x: number; y: number; width: number; height: number; shadow: 'combined' | 'only' | 'none' }
export function renderLayers(canvas: HTMLCanvasElement, layers?: Layer[], crop?: Crop | null, master?: ImageBitmap): HTMLCanvasElement
export function renderLayers(canvas: HTMLCanvasElement, layers: Layer[], crop: Crop | null, master: ImageBitmap | undefined, tile: LayerWindow): HTMLCanvasElement | undefined
/** Composites back to front onto an owned, cropped canvas. */
export function renderLayers(
  canvas: HTMLCanvasElement,
  layers: Layer[] = [],
  crop: Crop | null = null,
  master?: ImageBitmap,
  tile?: LayerWindow,
) {
  if (!layers.length) return canvas
  const ctx = canvas.getContext('2d')!
  const { width, height } = tile ?? canvas
  for (const layer of layers) {
    if (!layer.visible || !layer.opacity) continue
    ctx.save()
    try {
      const box =
        master && layer.kind === 'image'
          ? { ...imageGeometry(layer, width, height, master.width / master.height, crop), img: master }
          : layerBox(ctx, layer, width, height, crop)
      if (!box) {
        if (tile) throw Error('图层读取失败')
        continue
      }
      // Conservative bounds include rotated glyph overhang and blur.
      const pad = tile ? Math.hypot(box.w, box.h) / 2 + width * .025 + 3 +
        (layer.kind === 'text' ? width * layer.size : 0) : 0
      if (tile && (box.x + pad < tile.x || box.x - pad > tile.x + canvas.width ||
        box.y + pad < tile.y || box.y - pad > tile.y + canvas.height)) return
      const shift = tile?.shadow === 'only' ? canvas.width + Math.abs(box.x - tile.x) + pad + 1 : 0
      ctx.resetTransform()
      ctx.translate(box.x - (tile?.x ?? 0) - shift, box.y - (tile?.y ?? 0))
      ctx.rotate((box.angle * Math.PI) / 180)
      if (box.mirrored) ctx.scale(-1, 1)
      ctx.globalAlpha = layer.opacity
      ctx.globalCompositeOperation = tile ? 'source-over' : layer.blend
      if (layer.shadow && tile?.shadow !== 'none') {
        if (shift) ctx.shadowOffsetX = shift
        ctx.shadowColor = 'rgba(0,0,0,.6)'
        ctx.shadowOffsetY = width * 0.0016
        ctx.shadowBlur = width * 0.004
      }
      if ('img' in box) {
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(box.img, -box.w / 2, -box.h / 2, box.w, box.h)
      } else if (box.lines) {
        ctx.fillStyle = layer.color
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        const start = (box.lineHeight - box.h) / 2
        box.lines.forEach((line, i) => ctx.fillText(line, 0, start + i * box.lineHeight))
      }
    } finally {
      ctx.restore()
    }
  }
  return canvas
}
