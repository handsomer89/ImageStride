import { useLayoutEffect, useRef } from 'react'
import { sameEdit } from '../../core/equality'
import { whiteBase } from '../../engine/sourcePixels'
import { rasters } from '../../engine/rasterBudget'
import type { Crop, Edit } from '../../core/model'
import { windowSampler } from '../../engine/portrait/shapeWindow'
import { clearFrame } from './inspectionQueue'
import { detailPlacement, type OriginalWindow, type PixelWindow } from './pixelWindow'

type Props = {
  source: HTMLCanvasElement | ImageBitmap
  shape?: Edit
  tile: PixelWindow
  dpr: number
  original?: OriginalWindow
  patch?: Crop
  detail?: { width: number; height: number; region: Crop; working?: HTMLCanvasElement; crop: Crop }
}

// The export surface stays detached. Drawing only the visible rectangle avoids
// promoting a second, full-size 45 MP canvas to the compositor for each pane.
export default function PixelTile({ source, shape, tile, dpr, original, patch, detail }: Props) {
  const node = useRef<HTMLCanvasElement>(null)
  const { x, y, w, h, imageWidth, imageHeight } = tile
  const region = detail?.region
  const working = detail?.working
  const [a, b, c, d, e, f] = original?.transform ?? [1, 0, 0, 1, 0, 0]
  useLayoutEffect(() => {
    const surface = node.current!
    return () => clearFrame(surface)
  }, [])
  const paint = useRef<((edit: Edit) => void) | undefined>(undefined)
  const guard = shape?.guard
  const sculpt = !!shape
  useLayoutEffect(() => {
    const canvas = node.current!
    if (canvas.width !== w) canvas.width = w
    if (canvas.height !== h) canvas.height = h
    const ctx = canvas.getContext('2d')!
    ctx.resetTransform()
    ctx.globalCompositeOperation = 'copy'
    if (original) {
      whiteBase(ctx)
      ctx.globalCompositeOperation = 'source-over'
      ctx.setTransform(a, b, c, d, e, f)
      ctx.imageSmoothingEnabled = true
      if (patch) ctx.drawImage(source, patch.x, patch.y, patch.w, patch.h)
      else ctx.drawImage(source, 0, 0)
    } else if (detail && region) {
      const { sx, sy, covered } = detailPlacement(tile, region, detail.width, detail.height)
      if (working && !covered) {
        const { x: u, y: v, w: cw, h: ch } = detail.crop
        ctx.imageSmoothingEnabled = true
        ctx.drawImage(working, u * working.width, v * working.height, cw * working.width, ch * working.height,
          -x, -y, imageWidth, imageHeight)
        ctx.globalCompositeOperation = 'source-over'
      }
      ctx.imageSmoothingEnabled = sx < 1 || sy < 1
      ctx.setTransform(sx, 0, 0, sy, -x, -y)
      ctx.drawImage(source, region.x, region.y)
    } else {
      ctx.imageSmoothingEnabled = imageWidth < source.width || imageHeight < source.height
      if (imageWidth === source.width && imageHeight === source.height)
        ctx.drawImage(source, x, y, w, h, 0, 0, w, h)
      else ctx.drawImage(source, -x, -y, imageWidth, imageHeight)
      if (!sculpt) return
      // Never publish a partial face. Reuse guard evidence for this source and
      // viewport, yield to pointer events, and keep only the last pending edit.
      const scratch = document.createElement('canvas')
      const read = scratch.getContext('2d', { willReadFrequently: true })!
      const sample = windowSampler(imageWidth, imageHeight, guard, (sx, sy, sw, sh) => {
        if (scratch.width !== sw) scratch.width = sw
        if (scratch.height !== sh) scratch.height = sh
        read.drawImage(source, sx, sy, sw, sh, 0, 0, sw, sh)
        return read.getImageData(0, 0, sw, sh)
      })
      const base = ctx.getImageData(0, 0, w, h)
      const pixels = new ImageData(w, h)
      const release = rasters.retain(base.data.byteLength + pixels.data.byteLength + 10 * 1024 ** 2)
      let latest: Edit | undefined
      let timer: number | undefined, pending: Edit | undefined
      let job: Generator<void> | undefined
      function advance() {
        timer = undefined
        if (!job && pending) {
          pixels.data.set(base.data)
          job = sample(tile, pending, pixels)
          pending = undefined
        }
        const start = performance.now()
        while (job && performance.now() - start < 9) {
          if (job.next().done) {
            ctx.putImageData(pixels, 0, 0)
            job = undefined
          }
        }
        if (job || pending) timer = window.setTimeout(advance, 0)
      }
      paint.current = edit => {
        if (sameEdit(latest, edit)) return
        latest = pending = edit
        if (timer === undefined) advance()
      }
      return () => {
        paint.current = undefined
        window.clearTimeout(timer)
        clearFrame(scratch)
        release()
      }
    }
  }, [source, sculpt, guard, x, y, w, h, imageWidth, imageHeight, patch, region, detail?.width, detail?.height,
    working, detail?.crop, a, b, c, d, e, f])
  useLayoutEffect(() => {
    if (shape) paint.current?.(shape)
  }, [source, shape, x, y, w, h, imageWidth, imageHeight])
  return (
    <canvas
      ref={node}
      className="isv-pixel-tile"
      data-side={original ? 'original' : 'edited'}
      data-offset-x={x}
      data-offset-y={y}
      data-image-width={imageWidth}
      data-image-height={imageHeight}
      style={{ left: x / dpr, top: y / dpr, width: w / dpr, height: h / dpr }}
    />
  )
}
