import { useEffect, useMemo, useState } from 'react'
import type { Photo } from '../../core/model'
import { cropCanvas, resize } from '../../engine/render'
import { prepareLayers, type Layer } from '../../engine/layers'
import { checkScene, sceneInput, sceneLayers } from '../../engine/generation/photoLayers'
import { messageOf } from './GenerationModels'

type Prepared = { layers: Layer[]; error?: string }

export function usePhotoInput(image: HTMLCanvasElement | undefined, photo: Photo | undefined) {
  const layers = useMemo(() => sceneLayers(photo?.edit.layers), [photo?.edit.layers])
  const [prepared, finish] = useState<Prepared>()
  useEffect(() => {
    if (!layers.length) return
    let live = true
    const prepare = async () => {
      checkScene(layers)
      await prepareLayers(layers)
    }
    void prepare().then(
      () => {
        if (live) finish({ layers })
      },
      (e) => {
        if (live) finish({ layers, error: messageOf(e) })
      },
    )
    return () => {
      live = false
    }
  }, [layers])
  const waiting = layers.length > 0 && prepared?.layers !== layers
  const error = prepared?.layers === layers ? prepared.error : undefined
  // Updating a photo's export status must not reset the selection. The
  // processed image already changes when adjustments or orientation change.
  const input = useMemo(() => {
    if (!image || !photo || waiting || error) return
    const { view, local } = sceneInput(image, cropCanvas(image, photo.edit), photo.edit.crop, layers)
    return { source: resize(view, 2048), local }
  }, [image, photo?.id, photo?.edit.crop, layers, waiting, error])
  return { ...input, error, waiting, registered: layers.length }
}
