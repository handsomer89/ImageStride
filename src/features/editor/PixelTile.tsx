import { useLayoutEffect, useRef } from 'react'
import type { Crop } from '../../core/model'
import { clearFrame } from './inspectionQueue'
import type { OriginalWindow, PixelWindow } from './pixelWindow'

type Props = {
  source: HTMLCanvasElement | ImageBitmap
  tile: PixelWindow
  dpr: number
  original?: OriginalWindow
  patch?: Crop
  detail?: { width: number; height: number; region: Crop }
}

// The export surface stays detached. Drawing only the visible rectangle avoids
// promoting a second, full-size 45 MP canvas to the compositor for each pane.
export default function PixelTile({ source, tile, dpr, original, patch, detail }: Props) {
  const node = useRef<HTMLCanvasElement>(null)
  const { x, y, w, h, imageWidth, imageHeight } = tile
  const region = detail?.region
  const [a, b, c, d, e, f] = original?.transform ?? [1, 0, 0, 1, 0, 0]
  useLayoutEffect(() => {
    const surface = node.current!
    return () => clearFrame(surface)
  }, [])
  useLayoutEffect(() => {
    const canvas = node.current!
    if (canvas.width !== w) canvas.width = w
    if (canvas.height !== h) canvas.height = h
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    ctx.setTransform(a, b, c, d, e, f)
    ctx.globalCompositeOperation = 'copy'
    if (original) {
      ctx.imageSmoothingEnabled = true
      if (patch) ctx.drawImage(source, patch.x, patch.y, patch.w, patch.h)
      else ctx.drawImage(source, 0, 0)
    } else if (detail && region) {
      const sx = imageWidth / detail.width, sy = imageHeight / detail.height
      ctx.imageSmoothingEnabled = sx < 1 || sy < 1
      ctx.setTransform(sx, 0, 0, sy, -x, -y)
      ctx.drawImage(source, region.x, region.y)
    } else {
      ctx.imageSmoothingEnabled = imageWidth < source.width || imageHeight < source.height
      if (imageWidth === source.width && imageHeight === source.height)
        ctx.drawImage(source, x, y, w, h, 0, 0, w, h)
      else ctx.drawImage(source, -x, -y, imageWidth, imageHeight)
    }
  }, [source, x, y, w, h, imageWidth, imageHeight, patch, region, detail?.width, detail?.height, a, b, c, d, e, f])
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
