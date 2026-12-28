import type { Edit } from '../../core/model'
import { renderLayers } from '../layers'
import { visitLayers } from '../layerMasters'
import { desktop } from '../../platform/desktop'
import type { LayerPatch } from './composite'

// Rasterize only overlay assets using the system fonts and original photo
// registration. Each transfer is <=4 MiB, with one live master and one
// outstanding tile. No photo pixels are read back on the UI thread.
export async function paintLayers(
  edit: Edit, width: number, height: number, signal: AbortSignal,
  send: (patch: LayerPatch) => Promise<void>,
) {
  if (!edit.layers?.length) return
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb' })
  if (!ctx) throw Error('无法创建图层画布')
  try {
    await visitLayers(edit.layers, desktop?.loadLayerMaster, signal, async (layer, master) => {
      const first = layer.shadow && layer.blend !== 'source-over' ? 0 : 1
      const edge = 1024
      for (let pass = first; pass <= 1; pass++) {
        for (let y = 0; y < height; y += edge) for (let x = 0; x < width; x += edge) {
          signal.throwIfAborted()
          const w = Math.min(edge, width - x), h = Math.min(edge, height - y)
          if (canvas.width !== w) canvas.width = w
          if (canvas.height !== h) canvas.height = h
          ctx.clearRect(0, 0, w, h)
          const drawn = renderLayers(canvas, [layer], edit.crop, master, {
            x, y, width, height, shadow: first ? 'combined' : pass ? 'none' : 'only',
          })
          if (!drawn) continue
          await send({ x, y, patch: ctx.getImageData(0, 0, w, h), blend: layer.blend })
        }
      }
    })
  } finally {
    canvas.width = canvas.height = 0
  }
}
