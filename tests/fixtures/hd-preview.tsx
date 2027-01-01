// Mounted only by hd-preview-pixels.spec.ts. Render the actual Viewer and export
// worker, keeping both the synthetic original and the reference output in memory.
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { blank, sizeOf, type Photo } from '../../src/core/model'
import { developDefaults } from '../../src/engine/develop/settings'
import { localDefaults } from '../../src/engine/localAdjust'
import { generatedLayerImage } from '../../src/engine/layers'
import { photoFrame } from '../../src/engine/layerGeometry'
import { parseCube } from '../../src/engine/lut'
import { backgroundDefaults } from '../../src/engine/masks/backdrop'
import { packImage } from '../../src/engine/masks/backgroundImage'
import { pack } from '../../src/engine/masks/raster'
import { defaultRegion } from '../../src/engine/masks/semantic'
import {
  canvas,
  outputFor,
  pixelsCanvas,
  read,
  renderPixels,
  setHardware,
  sourceFor,
} from '../../src/engine/render'
import Viewer from '../../src/features/editor/Viewer'
export { fullSize } from '../../src/engine/fullSize'
export { exportStats } from '../../src/engine/workerClient'

let reference: HTMLCanvasElement
export async function mount(width: number, height: number, hardware: boolean) {
  setHardware(hardware)
  const edit = blank()
  edit.rotation = 1
  edit.mirror = true
  edit.crop = { x: 0.067, y: 0.041, w: 0.839, h: 0.906 }
  edit.develop = { ...developDefaults, fbdd: 1, recover: true, texture: 13 }
  Object.assign(edit.values, { exposure: 0.23, sharpness: 38, grain: 57 })
  edit.curves = { red: [[0, 0], [130, 167], [255, 255]] }
  edit.lut = parseCube('LUT_3D_SIZE 2\n0 0 0\n0 0 1\n0 1 0\n0 1 1\n1 0 0\n1 0 1\n1 1 0\n1 1 1')
  // The inverse sample at the tip of this stroke is outside the visible tile.
  edit.warps = [{ x: 0.09, y: 0.45, dx: 0.54, dy: 0.12, r: 0.067 }]
  edit.semantic = {
    map: pack(3, 1, 2, Uint8Array.of(6, 6, 6, 0, 255, 0)),
    layers: [{ ...defaultRegion, exposure: -0.52, temp: 17 }],
  }

  // Proxies are deliberately red. Only the masters have the two test colours.
  const proxy = canvas(8, 8)
  const ctx = proxy.getContext('2d')!
  ctx.fillStyle = 'red'
  ctx.fillRect(0, 0, 8, 8)
  edit.background = {
    ...backgroundDefaults,
    quality: 'semantic',
    mode: 'image',
    matte: pack(1, 7, 1, Uint8Array.of(0, 0, 255, 255, 255, 0, 0)),
    image: { ...packImage(read(proxy)), master: { id: 'scene', width: 64, height: 64 } },
  }
  const patch = await generatedLayerImage(proxy, '局部生成')
  patch.size = 1
  patch.photoFrame = photoFrame({ x: 0.41, y: 0.42, w: 0.08, h: 0.19 })
  patch.master = { id: 'patch', width: 64, height: 64 }
  edit.layers = [patch]
  // The desktop bridge returns a decoded PNG for this synthetic RAW variant.
  const photo: Photo = {
    id: 'grid', name: 'grid.dng', width, height, edit, thumb: '', exported: false, raw: true,
  }
  reference = await outputFor(photo, 0, false)
  await show(photo, hardware)
}

export async function mountRegion(width: number, height: number, hardware: boolean, spatial = false) {
  setHardware(hardware)
  const edit = blank()
  edit.manual = ['exposure']
  Object.assign(edit.values, {
    exposure: 0.44, contrast: 12, highlights: -16, shadows: 22, whites: -18, blacks: 10,
    temp: 17, tint: -8, vibrance: 8, saturation: 6,
  })
  if (spatial) {
    edit.rotation = 3
    edit.mirror = true
    edit.crop = { x: 111 / height, y: 139 / width, w: 1230 / height, h: 1771 / width }
    edit.develop = { ...developDefaults, clarity: 12, amount: 23 }
    Object.assign(edit.values, { sharpness: 30, vignette: 25 })
    edit.mixer = [{ hue: -27, sat: 32, lum: 11 }]
    edit.curves = { red: [[0, 0], [130, 167], [255, 255]] }
    edit.local = { ...localDefaults, angle: 33, exposure: -.6 }
    edit.semantic = {
      map: pack(3, 1, 2, Uint8Array.of(6, 6, 6, 0, 255, 0)),
      layers: [{ ...defaultRegion, exposure: -.52, temp: 17 }],
    }
  }
  const photo = { id: 'grid', name: 'grid.png', width, height, edit, thumb: '', exported: false }
  reference = await outputFor(photo, 0, false)
  await show(photo, hardware)
}

export async function mountLifecycle(width: number, height: number) {
  const edit = blank()
  edit.values.exposure = 0.3
  await show({ id: 'grid', name: 'grid.png', width, height, edit, thumb: '', exported: false }, false)
}

export let update: (action: 'hardware' | 'reload' | 'draft' | 'resume') => void

async function show(photo: Photo, hardware: boolean) {
  const { edit } = photo
  setHardware(hardware)
  const original = await sourceFor(photo, 1280)
  const edited = pixelsCanvas(renderPixels(read(original), edit))
  const noop = () => {}
  const root = createRoot(document.body)
  let revision = 1
  let settings = { hardware }
  // Keep the exact same Photo and Edit identities across settings and reloads.
  update = (action) => {
    if (action === 'hardware') {
      settings = { hardware: !settings.hardware }
      setHardware(settings.hardware)
    }
    if (action === 'reload') revision++
    flushSync(() =>
      root.render(
        <Viewer
          photo={action === 'draft' ? undefined : photo}
          renderSettings={settings}
          {...sizeOf(photo, false)}
          original={original}
          edited={edited}
          layers={edit.layers}
          crop={edit.crop}
          filename={photo.name}
          mode="single"
          tool="hand"
          showOriginal={false}
          onWarp={noop}
          onCrop={noop}
          onCancel={noop}
          onHeal={noop}
          onPickReference={noop}
          revision={revision}
        />,
      ),
    )
  }
  update('resume')
}

export function compare(tile: HTMLCanvasElement) {
  const x = Number(tile.dataset.offsetX)
  const y = Number(tile.dataset.offsetY)
  const expected = reference.getContext('2d')!.getImageData(x, y, tile.width, tile.height).data
  const actual = read(tile).data
  let changed = 0, scene = 0, patch = 0
  for (let i = 0; i < actual.length; i += 4) {
    for (let c = i; c < i + 4; c++) if (actual[c] !== expected[c]) changed++
    const rgb = (actual[i] << 16) | (actual[i + 1] << 8) | actual[i + 2]
    if (rgb === 0x32c770) scene++
    if (rgb === 0x9148cc) patch++
  }
  return {
    x, y, changed, scene, patch,
    pixels: actual.length / 4,
    width: reference.width,
    height: reference.height,
  }
}
