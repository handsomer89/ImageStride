import { memo, useEffect, useRef } from 'react'
import type { Edit } from '../../core/model'
import { canvas, cropCanvas, read, renderPixels } from '../../engine/render'
import { paintWhenReady, renderLayers } from '../../engine/layers'
import { isThumbnailURL } from '../../../desktop/thumbnail-url.mjs'

const observers = new WeakMap<Element, IntersectionObserver>()
const waiting = new WeakMap<Element, () => void>()

// Share one observer per scrolling surface. A small margin makes nearby
// thumbnails ready before scrolling, including in a vertical filmstrip.
function whenNear(out: Element, start: () => void) {
  const root = out.closest('.fs-rail, .home-shelf')
  if (!root) {
    start()
    return
  }
  let observer = observers.get(root)
  if (!observer) {
    observer = new IntersectionObserver(
      (entries, view) => {
        for (const { isIntersecting, target } of entries) {
          if (!isIntersecting) continue
          view.unobserve(target)
          const render = waiting.get(target)
          waiting.delete(target)
          render?.()
        }
      },
      { root, rootMargin: '160px' },
    )
    observers.set(root, observer)
  }
  waiting.set(out, start)
  observer.observe(out)
  return () => {
    observer.unobserve(out)
    waiting.delete(out)
  }
}

function paint(out: HTMLCanvasElement, img: HTMLImageElement, edit: Edit, gallery: boolean) {
  const turn = edit.rotation % 2
  const scale = Math.min(1, (gallery ? 340 : 172) / Math.max(img.naturalWidth, img.naturalHeight))
  const w = Math.max(1, Math.round(img.naturalWidth * scale))
  const h = Math.max(1, Math.round(img.naturalHeight * scale))
  const buffer = canvas(turn ? h : w, turn ? w : h)
  const ctx = buffer.getContext('2d', { willReadFrequently: true })!
  ctx.translate(buffer.width / 2, buffer.height / 2)
  ctx.scale(edit.mirror ? -1 : 1, 1)
  ctx.rotate((edit.rotation * Math.PI) / 2)
  ctx.drawImage(img, -w / 2, -h / 2, w, h)
  ctx.putImageData(renderPixels(read(buffer), edit), 0, 0)
  const result = cropCanvas(buffer, edit)
  if (edit.layers?.length) renderLayers(result, edit.layers, edit.crop)
  out.width = result.width
  out.height = result.height
  out.getContext('2d')!.drawImage(result, 0, 0)
}

// Reuse the catalog thumbnail. Selection changes must never decode an original.
export const Thumbnail = memo(function Thumbnail({
  thumb,
  edit,
  gallery,
}: {
  thumb: string
  edit: Edit | null
  gallery: boolean
}) {
  const target = useRef<HTMLCanvasElement>(null)
  const source = useRef<HTMLImageElement>(null)
  const lazy = !edit && isThumbnailURL(thumb)
  useEffect(() => {
    if (lazy) {
      const img = source.current
      if (!img || img.hasAttribute('src')) return
      return whenNear(img, () => {
        img.src = thumb
      })
    }
    const out = target.current
    if (!out || !edit) return
    let cancel: (() => void) | undefined
    let image: HTMLImageElement | undefined
    const stop = whenNear(out, () => {
      const img = new Image()
      image = img
      img.onload = () => {
        image = undefined
        cancel = paintWhenReady(edit.layers, () => paint(out, img, edit, gallery))
      }
      img.src = thumb
    })
    return () => {
      stop?.()
      if (image) {
        image.onload = null
        image.removeAttribute('src')
      }
      cancel?.()
      // Scrolling can retire many edited cards before the next GC. Keep the
      // previous pixels only when this same canvas will receive another edit.
      if (!out.isConnected) out.width = out.height = 0
    }
  }, [thumb, edit, gallery, lazy])
  return edit ? (
    <canvas ref={target} />
  ) : (
    <img
      key={lazy ? thumb : 'inline'}
      ref={source}
      src={lazy ? undefined : thumb}
      alt=""
      loading={lazy ? 'eager' : 'lazy'}
      draggable={false}
    />
  )
})
