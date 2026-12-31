// Exercise the real Viewer, inspection queue, precision worker and display.
// The desktop bridge and the originals are synthetic, with no camera files.
import { createRoot } from 'react-dom/client'
import { blank, type Photo } from '../../src/core/model'
import { setHardware } from '../../src/engine/render'
import { fullSize } from '../../src/engine/fullSize'
import { hasResident, rememberRaw } from '../../src/engine/precision/input'
import { useOutputFit, type OutputFit } from '../../src/features/editor/outputFit'
import Viewer from '../../src/features/editor/Viewer'

const root = createRoot(document.body)
let photo: Photo
export const resident = () => hasResident(photo)
// Occupy the automatic slot without notifying the foreground/busy subscribers.
const otherPreview = new AbortController()
export const holdPreview = () => fullSize.reserve(otherPreview)
export const releasePreview = () => otherPreview.abort()
let histogram: HTMLCanvasElement | undefined
const onFitHistogram = (display?: HTMLCanvasElement) => { histogram = display }
export function statistic() {
  return histogram?.width ? [histogram.width, histogram.height,
    histogram.getContext('2d')!.getImageData(0, 0, 1, 1).data[0]] : null
}
let draw: () => void
let original: Photo
export function change(action: 'edit' | 'crop' | 'undo' | 'reload') {
  if (action === 'undo') photo = original
  else if (action === 'reload') revision++
  else if (action === 'crop') photo = { ...photo, edit: { ...photo.edit, crop: { x: 0, y: 0, w: 0.5, h: 0.5 } } }
  else photo = { ...photo, edit: { ...photo.edit, values: { ...photo.edit.values, exposure: 0 } } }
  draw()
}
let revision = 1
const sample = (i: number) => (i * 577 + 113) & 65535
export function mount(mode: 'raw' | 'cold' | 'png16' | 'large' | 'color', id = 'grid') {
  setHardware(false)
  const color = mode === 'color'
  const raw = mode === 'raw' || mode === 'cold' || color
  const width = color ? 2048 : raw ? 3201 : mode === 'large' ? 6000 : 1536
  const height = color ? 1344 : raw ? 2201 : mode === 'large' ? 4500 : 960
  const edit = blank()
  edit.softExposure = false
  edit.values.exposure = color ? 1 : -1
  photo = { id, name: 'grid', width, height, raw, precisionSource: raw ? 'raw' : 'png16',
    thumb: '', exported: false, edit }
  if (mode === 'raw' || color) {
    const data = new Uint16Array(3 * width * height)
    for (let i = 0; i < data.length; i++) data[i] = color ? Math.floor(i / 3) % 2 * 65535 : sample(i)
    rememberRaw(photo, {
      width, height, data: data.buffer, channels: 3, stride: 6 * width, byteOrder: 'le',
      transfer: 'linear', colorSpace: 'linear-srgb', format: 'rgb16', orientation: 1,
      blackLevel: 0, whiteLevel: 65535, variant: { decoder: 'libraw-native', version: 'fixture', fbdd: 0, recover: false },
    }, 'cached')
  }
  const proxy = document.createElement('canvas')
  proxy.width = 1024
  proxy.height = Math.round(proxy.width * height / width)
  if (color) {
    // Alternating black/white columns, reduced before +1 EV, clip to white.
    const ctx = proxy.getContext('2d')!
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, proxy.width, proxy.height)
  }
  const noop = () => {}
  original = photo
  draw = () => root.render(
    <Viewer photo={photo} width={width} height={height} original={proxy} edited={proxy} onFit={color ? noop : undefined}
      crop={photo.edit.crop} onFitHistogram={onFitHistogram} filename={photo.name} mode="single" tool="hand" showOriginal={false}
      onWarp={noop} onCrop={noop} onCancel={noop} onHeal={noop} onPickReference={noop} revision={revision} />,
  )
  draw()
}

export function measure(tile: HTMLCanvasElement) {
  const x = Number(tile.dataset.offsetX), y = Number(tile.dataset.offsetY)
  const { width, height } = tile
  const data = tile.getContext('2d')!.getImageData(0, 0, width, height).data
  let error = 0
  for (let row = 0, i = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const p = ((row + y) * photo.width + x + col) * 3
      for (let c = 0; c < 3; c++) {
        const v = (photo.raw ? sample(p + c) / 65535 : ((0.5 + 0.055) / 1.055) ** 2.4) / 2
        const encoded = v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055
        error = Math.max(error, Math.abs(data[i++] - Math.round(encoded * 255)))
      }
      i++
    }
  }
  return { x, y, error }
}

let fit: OutputFit | undefined
let delivery: ReturnType<OutputFit['begin']> | undefined
const parent = new AbortController()
export function cancelDelivery() { parent.abort() }
export function mountOutput() {
  const edit = blank()
  edit.values.exposure = 1
  photo = { id: 'grid', name: 'grid.png', width: 2048, height: 1344, thumb: '', exported: false, edit }
  const image = document.createElement('canvas')
  image.width = 1024
  image.height = 672
  const ctx = image.getContext('2d')!
  ctx.fillStyle = 'white'
  ctx.fillRect(0, 0, 1024, 672)
  const noop = () => {}
  function Display() {
    fit = useOutputFit(photo, revision, onFitHistogram)
    return <Viewer width={photo.width} height={photo.height} original={image} edited={image} outputFit={fit}
      crop={null} filename={photo.name} mode="single" tool="hand" showOriginal={false} onWarp={noop}
      onCrop={noop} onCancel={noop} onHeal={noop} onPickReference={noop} revision={revision} />
  }
  draw = () => root.render(<Display />)
  draw()
}
export async function offerFrame(partial = false) {
  delivery = fit?.begin({ photo, maxEdge: 0, format: 'image/png', quality: 100 }, parent.signal)
  if (!delivery) return false
  const output = document.createElement('canvas')
  output.width = partial ? 1024 : photo.width
  output.height = photo.height
  const ctx = output.getContext('2d')!
  ctx.fillRect(0, 0, output.width, output.height)
  ctx.fillStyle = 'white'
  for (let x = 0; x < output.width; x += 2) ctx.fillRect(x, 0, 1, output.height)
  await delivery.inspect(output)
  output.width = output.height = 0
  return true
}
export async function deliver(written = true) {
  await delivery?.complete(written)
}
