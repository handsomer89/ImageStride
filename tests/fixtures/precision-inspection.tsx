// Exercise the real Viewer, inspection queue, precision worker and display.
// The desktop bridge and the originals are synthetic, with no camera files.
import { createRoot } from 'react-dom/client'
import { blank, type Photo } from '../../src/core/model'
import { setHardware } from '../../src/engine/render'
import { fullSize } from '../../src/engine/fullSize'
import { hasResident, rememberSource } from '../../src/engine/precision/input'
import Viewer from '../../src/features/editor/Viewer'

const root = createRoot(document.body)
let photo: Photo
export const resident = () => hasResident(photo)
// Occupy the automatic slot without notifying the foreground/busy subscribers.
const otherPreview = new AbortController()
export const holdPreview = () => fullSize.reserve(otherPreview)
export const releasePreview = () => otherPreview.abort()
let histogram: HTMLCanvasElement | undefined
const onFitFrame = (display?: HTMLCanvasElement) => { histogram = display }
export function statistic() {
  return histogram?.width ? [histogram.width, histogram.height,
    histogram.getContext('2d')!.getImageData(0, 0, 1, 1).data[0]] : null
}
let draw: (draft?: Photo['edit']) => void
let original: Photo
export function repair(points: { x: number; y: number }[], spots: number, commit: boolean) {
  const face = points.map(({ x, y }) => ({
    x: .5 + (x - .5) * 256 / photo.width,
    y: .5 + (y - .5) * 256 / photo.height,
  }))
  const edit: Photo['edit'] = { ...photo.edit, portrait: {
    landmarks: { faces: [face], bodies: [] }, values: { spots }, manual: ['spots'], people: {}, bodies: {},
  } }
  if (commit) photo = { ...photo, edit }
  draw(commit ? undefined : edit)
}
export function change(action: 'edit' | 'crop' | 'undo' | 'reload') {
  if (action === 'undo') photo = original
  else if (action === 'reload') revision++
  else if (action === 'crop') photo = { ...photo, edit: { ...photo.edit, crop: { x: 0, y: 0, w: 0.5, h: 0.5 } } }
  else photo = { ...photo, edit: { ...photo.edit, values: { ...photo.edit.values, exposure: 0 } } }
  draw()
}
let revision = 1
const sample = (i: number) => (i * 577 + 113) & 65535
export function mount(mode: 'raw' | 'cold' | 'png16' | 'png16-cold' | 'large' | 'color' | 'portrait', id = 'grid') {
  setHardware(false)
  const color = mode === 'color'
  const raw = mode === 'raw' || mode === 'cold' || color
  const width = color ? 2048 : raw ? 3201 : mode === 'large' ? 6000 : 1536
  const height = color ? 1344 : raw ? 2201 : mode === 'large' ? 4500 : 960
  const edit = blank()
  edit.softExposure = false
  edit.values.exposure = color ? 1 : mode === 'portrait' ? 0 : -1
  photo = { id, name: 'grid', width, height, raw, precisionSource: raw ? 'raw' : 'png16',
    thumb: '', exported: false, edit }
  if (mode === 'raw' || color) {
    const data = new Uint16Array(3 * width * height)
    for (let i = 0; i < data.length; i++) data[i] = color ? Math.floor(i / 3) % 2 * 65535 : sample(i)
    rememberSource(photo, {
      width, height, data: data.buffer, channels: 3, stride: 6 * width, byteOrder: 'le',
      transfer: 'linear', colorSpace: 'linear-srgb', format: 'rgb16', orientation: 1,
      // The area-integral reference uses saturated whites even after roll-off.
      blackLevel: 0, whiteLevel: 65535, scale: color ? 6 : 1,
      variant: { decoder: 'libraw-native', version: 'fixture' },
    }, 'cached')
  } else if (mode === 'png16' || mode === 'portrait') {
    // Unified selected PNG16 is now decoded and reserved by its precision
    // workspace before Viewer mounts; a cold source remains explicit.
    const data = new Uint16Array(3 * width * height).fill(32768)
    if (mode === 'portrait') {
      // A small dark mark on a synthetic, uniformly coloured patch.
      const skin = [202, 154, 127].map(x => x * 257)
      const spot = [135, 87, 66].map(x => x * 257)
      for (let y = -128; y < 128; y++) for (let x = -128; x < 128; x++) {
        const index = (height / 2 + y) * width + width / 2 + x
        data.set(Math.abs(x + 50) <= 1 && Math.abs(y - 16) <= 1 ? spot : skin, 3 * index)
      }
    }
    rememberSource(photo, { width, height, data: data.buffer, transfer: 'srgb' }, 'cached')
  }
  const proxy = document.createElement('canvas')
  proxy.width = 1024
  proxy.height = Math.round(proxy.width * height / width)
  if (mode === 'raw') {
    // At -1 EV no channel of the actual linear fixture can reach this green.
    const ctx = proxy.getContext('2d')!
    ctx.fillStyle = '#00ff80'
    ctx.fillRect(0, 0, proxy.width, proxy.height)
  }
  if (color) {
    // Averaging before +1 EV pushes the proxy to display white.
    const ctx = proxy.getContext('2d')!
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, proxy.width, proxy.height)
  }
  const noop = () => {}
  original = photo
  draw = gradeDraft => root.render(
    <Viewer photo={photo} gradeDraft={gradeDraft} precisionPending={!!gradeDraft} fitColorReady={color && !gradeDraft}
      width={width} height={height} original={proxy} edited={proxy}
      crop={photo.edit.crop} onFitFrame={onFitFrame} filename={photo.name} mode="single" tool="hand" showOriginal={false}
      onWarp={noop} onCrop={noop} onCancel={noop} onHeal={noop} onPickReference={noop} revision={revision} />,
  )
  draw()
}

export function measure(tile: HTMLCanvasElement, width = tile.width) {
  const x = Number(tile.dataset.offsetX), y = Number(tile.dataset.offsetY)
  const { height } = tile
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

// Actual selected-source and preview worker paths: the only difference
// from Electron is the intercepted local-original and memory bridge.
import { PrecisionWorkspace, WorkspaceHistory } from '../../src/engine/precision/workspace'
let workspace: PrecisionWorkspace | undefined
export async function mountUnified(kind: 'png16' | 'png8' | 'jpeg', width = 6144, height = 4000) {
  workspace?.dispose()
  setHardware(false)
  const edit = blank()
  edit.softExposure = false
  edit.values.exposure = 1
  photo = { id: 'grid', name: kind, width, height, precisionSource: 'srgb',
    thumb: '', exported: false, edit }
  const selected = photo
  const paint = (base: HTMLCanvasElement, edited: HTMLCanvasElement) => {
    const noop = () => {}
    root.render(<Viewer photo={selected} width={width} height={height} original={base} edited={edited}
      fitColorReady={true} crop={null} onFitFrame={onFitFrame} filename={selected.name}
      mode="single" tool="hand" showOriginal={false} onWarp={noop} onCrop={noop}
      onCancel={noop} onHeal={noop} onPickReference={noop} revision={revision} />)
  }
  const recent = new WorkspaceHistory()
  await new Promise<void>((resolve, reject) => {
    workspace = new PrecisionWorkspace(selected, recent, frame => {
      paint(frame.original, frame.processed)
      resolve()
    }, reject)
    workspace.render(edit, false, false)
  })
}
export function unifiedResident() { return hasResident(photo) }

import { fitColorCandidate, fitGrid } from '../../src/features/editor/previewQuality'
export function unifiedDebug() {
  const c = document.querySelector<HTMLCanvasElement>('.isv-photo canvas')
  return { color: !!c && fitColorCandidate(photo), grid: c && fitGrid(photo, Math.max(c.width, c.height)),
    resident: unifiedResident(), focus: document.hasFocus(),
    hidden: document.hidden, busy: fullSize.busy(), pixel: c?.getContext('2d')?.getImageData(0, 0, 1, 1).data[0] }
}

export const unifiedTrim = () => workspace?.pressure({ ramGiB: 16, availableGiB: 1.25 }, 0, false)
