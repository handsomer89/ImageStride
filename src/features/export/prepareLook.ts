import { resize, sourceFor } from '../../engine/render'
import { registerPortraitCanvas } from '../../engine/portrait/source'
import { scaledPreset } from '../../core/model'
import { hasSingleLeft } from '../../core/presets/sections'
import { needsAnalysis, prepareEffects, withPreset } from '../editor/recipe'
import { installed } from '../../platform/models'
import { modelRequirements } from '../presets/RequiredModels'
import type { OutputLook } from './encodeOutput'
import type { ExportLook } from './exportLook'

export function prepareLook(look: ExportLook, accelerated: boolean): OutputLook {
  const { id, protect } = look
  // Upscaling belongs to the output request. It must never run twice or change
  // an explicitly chosen delivery size.
  const preset = { ...look.preset, detail: undefined }
  // Export receives a stored preset directly. Use the editor's 100% expansion
  // for legacy linked controls, respecting explicit independent sides.
  if (hasSingleLeft(preset.portrait)) preset.portrait = scaledPreset(preset, 100).portrait
  const needs = modelRequirements(preset).map((model) => [model, installed(model)])
  return {
    key: JSON.stringify([id, protect, accelerated, needs, preset.cropRatio]),
    async prepare(photo, signal, report) {
      signal.throwIfAborted()
      const base = withPreset(photo.edit, preset, protect)
      if (!needsAnalysis(preset) && preset.cropRatio === undefined) return { photo: { ...photo, edit: base } }

      const progress = (stage: string) => {
        signal.throwIfAborted()
        report(stage)
      }
      let source: Promise<HTMLCanvasElement> | undefined
      const { edit, issues } = await prepareEffects(
        photo,
        base,
        preset,
        protect,
        accelerated,
        progress,
        undefined,
        async (resolved, edge) => {
          // Wait for recipe.ts to resolve RAW FBDD and protected fields. If
          // this photo already has all the masks it needs, skip this loader.
          signal.throwIfAborted()
          const canvas = await (source ??= sourceFor({ ...photo, edit: resolved }, 0, signal))
          signal.throwIfAborted()
          const preview = resize(canvas, edge)
          if (photo.sample === undefined && (preset.repair || preset.complexion))
            registerPortraitCanvas(preview, canvas)
          return preview
        },
        signal,
      )
      signal.throwIfAborted()
      // Re-throw a failed decode even if the effect caught it as a missing
      // detection. On success the renderer owns this exact full-size canvas.
      return { photo: { ...photo, edit }, decoded: await source, warnings: [...issues] }
    },
  }
}
