import { useLayoutEffect, useMemo, useRef } from 'react'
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
  pending,
}: {
  image: HTMLCanvasElement
  crop?: Crop
  revision?: number
  layers?: Layer[]
  surface?: FitSurface
  refine?: boolean
  pending?: boolean
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const { x, y, w, h } = crop
  const input = useMemo(() => ({ image, patchable: !layers?.length && !x && !y && w === 1 && h === 1 }),
    [image, x, y, w, h, revision, layers])
  const last = useRef<typeof input>(undefined)
  useLayoutEffect(() => {
    const canvas = ref.current!
    const iw = image.width
    const ih = image.height
    if (!iw || !ih) return
    const previous = last.current
    last.current = input
    if (canvas.dataset.colorFit) {
      delete canvas.dataset.colorFit
      // Do not replace a calibrated frame with its own older proxy while
      // the first new edit is still rendering. No stale patch may use it.
      if (pending && previous === input) {
        last.current = undefined
        return
      }
    } else if (previous?.patchable && input.patchable && paintSpot(canvas, image, previous.image)) return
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
  }, [input, surface])
  useLayoutEffect(() => {
    const canvas = ref.current!
    return () => surface?.park(canvas)
  }, [surface])
  useLayoutEffect(() => {
    if (surface && refine) return refineFitColor(ref.current!, surface)
  }, [surface, refine])
  return <canvas ref={ref} />
}
