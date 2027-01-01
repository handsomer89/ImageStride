import { useLayoutEffect, useRef } from 'react'
import type { Crop } from '../../core/model'
import { paintSpot } from '../../engine/healing/spotPreview'
import { paintWhenReady, renderLayers, type Layer } from '../../engine/layers'
import { full } from './canvas/crop'
import { refineFitColor, type FitSurface } from './fitColor'

// Only refresh the pixel buffer on actual edits. Pan and zoom just transform it.
export default function PhotoCanvas({
  image,
  crop = full,
  revision,
  layers,
  surface,
  refine,
}: {
  image: HTMLCanvasElement
  crop?: Crop
  revision?: number
  layers?: Layer[]
  surface?: FitSurface
  refine?: boolean
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const last = useRef<HTMLCanvasElement | null>(null)
  const { x, y, w, h } = crop
  useLayoutEffect(() => {
    const canvas = ref.current!
    const iw = image.width
    const ih = image.height
    if (!iw || !ih) return
    // A local patch is valid only on the exact ungraded working frame.
    const previous = canvas.dataset.colorFit ? null : last.current
    last.current = !layers?.length && !x && !y && w === 1 && h === 1 ? image : null
    if (previous && last.current && paintSpot(canvas, image, previous)) return
    if (canvas.dataset.colorFit) delete canvas.dataset.colorFit
    if (surface?.restore(canvas)) return
    return paintWhenReady(layers, () => {
      // A late layer proxy must never overwrite a full-resolution composite.
      if (canvas.dataset.colorFit) return
      canvas.width = Math.max(1, Math.round(iw * w))
      canvas.height = Math.max(1, Math.round(ih * h))
      // A readback can otherwise switch Chromium's resampling backend between
      // two revisions of the same translucent layer, diverging from PNG export.
      canvas
        .getContext('2d', { willReadFrequently: !!layers?.length })!
        .drawImage(image, x * iw, y * ih, w * iw, h * ih, 0, 0, canvas.width, canvas.height)
      if (layers?.length) renderLayers(canvas, layers, crop)
    })
  }, [image, x, y, w, h, revision, layers, surface])
  useLayoutEffect(() => {
    const canvas = ref.current!
    return () => surface?.park(canvas)
  }, [surface])
  useLayoutEffect(() => {
    if (surface && refine) return refineFitColor(ref.current!, surface)
  }, [surface, refine])
  return <canvas ref={ref} />
}
