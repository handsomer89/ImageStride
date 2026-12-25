/** Coordinates refer to the final cropped canvas. Size is a fraction of its width. */
export type Layer = {
  id: string
  kind: 'text' | 'image'
  name: string
  text: string
  src?: string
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
    x: layer.x + (layer.x > 0.95 ? -0.04 : 0.04),
    y: layer.y + (layer.y > 0.95 ? -0.04 : 0.04),
  }
  const decoded = decodedImages.get(layer)
  if (decoded) decodedImages.set(clone, decoded)
  return clone
}

const decodedImages = new WeakMap<Layer, HTMLImageElement>()
const recentImages = new Map<string, HTMLImageElement>()
const pendingImages = new Map<string, Promise<HTMLImageElement>>()

function imageFor(layer: Layer) {
  const image = decodedImages.get(layer) || (layer.src && recentImages.get(layer.src))
  if (image) decodedImages.set(layer, image)
  return image || undefined
}

// The project supplies raster data only. Never dereference an external resource.
export function validLayerImage(src: string | undefined): src is string {
  return !!src && /^data:image\/(?:webp|png|jpeg);base64,/.test(src)
}

async function loadImage(src: string) {
  const img = new Image()
  img.src = src
  await img.decode()
  recentImages.set(src, img)
  // Keep a small secondary cache for immutable copies made by the slider tools.
  if (recentImages.size > 8) recentImages.delete(recentImages.keys().next().value!)
  return img
}

/** Await after loading a project or before export, then render synchronously. */
export async function prepareLayers(layers: Layer[] = []) {
  await Promise.all(
    layers.map(async (layer) => {
      if (layer.kind !== 'image' || !layer.visible || imageFor(layer)) return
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

function layerBox(ctx: CanvasRenderingContext2D, layer: Layer, width: number) {
  const size = layer.size * width
  if (layer.kind === 'image') {
    const img = imageFor(layer)
    if (!img) return
    return { w: size, h: (size * img.naturalHeight) / img.naturalWidth, img }
  }
  const lines = layer.text.split('\n')
  ctx.font = textFont(layer, width)
  const lineHeight = size * 1.25
  const w = Math.max(...lines.map((line) => ctx.measureText(line).width))
  return { w, h: lineHeight * lines.length, lines, lineHeight }
}

/** Returns the frontmost visible layer at normalized (x, y). */
export function hitLayer(layers: Layer[], x: number, y: number, width: number, height: number) {
  const ctx = document.createElement('canvas').getContext('2d')!
  for (let i = layers.length - 1; i >= 0; i--) {
    const layer = layers[i]
    if (!layer.visible || !layer.opacity) continue
    const box = layerBox(ctx, layer, width)
    if (!box) continue
    const rad = (layer.rotation * Math.PI) / 180
    const dx = (x - layer.x) * width,
      dy = (y - layer.y) * height
    const localX = dx * Math.cos(rad) + dy * Math.sin(rad)
    const localY = dy * Math.cos(rad) - dx * Math.sin(rad)
    if (Math.abs(localX) <= box.w / 2 && Math.abs(localY) <= box.h / 2) return layer
  }
}

/** Composites back to front onto an owned, cropped canvas. */
export function renderLayers(canvas: HTMLCanvasElement, layers: Layer[] = []) {
  if (!layers.length) return canvas
  const ctx = canvas.getContext('2d')!
  const { width, height } = canvas
  for (const layer of layers) {
    if (!layer.visible || !layer.opacity) continue
    ctx.save()
    try {
      const box = layerBox(ctx, layer, width)
      if (!box) continue
      ctx.resetTransform()
      ctx.translate(layer.x * width, layer.y * height)
      ctx.rotate((layer.rotation * Math.PI) / 180)
      ctx.globalAlpha = layer.opacity
      ctx.globalCompositeOperation = layer.blend
      if (layer.shadow) {
        ctx.shadowColor = 'rgba(0,0,0,.6)'
        ctx.shadowOffsetY = width * 0.0016
        ctx.shadowBlur = width * 0.004
      }
      if (box.img) {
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
