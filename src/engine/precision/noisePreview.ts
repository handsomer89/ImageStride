import type { Edit } from '../../core/model.ts'
import { denoiseKey, developDefaults, hasNoise, hasMicro } from '../develop/settings.ts'
import { developPrecision } from './noise.ts'
import { networkInput, type NoiseLink } from './noiseNetwork.ts'
import type { LinearSurface } from './surface.ts'

export type CachedNoise = { key: string; input: LinearSurface }

function geometry(input: LinearSurface) {
  return [input.width, input.height, input.scale, input.transfer, input.protect].join('/')
}

// Every drag now runs on the same immutable grid as the final grade.
// Cache only finished passes. Only the selected AI result travels with
// the grid when its worker is parked, outside the short history budget.
export function previewNoise(restored?: CachedNoise) {
  let source: WeakRef<LinearSurface> | undefined
  let selected = restored
  const recent = new Map<string, LinearSurface>()
  let bytes = 0, limit = 40 * 1024 ** 2
  function take(key: string) {
    const value = recent.get(key)
    if (value) {
      recent.delete(key)
      bytes -= value.data.byteLength
    }
    return value
  }
  function resize(budget: number) {
    limit = budget
    while (recent.size && (bytes > limit || recent.size > 4)) take(recent.keys().next().value!)
  }
  function remember(key: string, value: LinearSurface) {
    take(key)
    if (!value.data.byteLength || value.data.byteLength > limit) return
    recent.set(key, value)
    bytes += value.data.byteLength
    resize(limit)
  }
  const prepare = async (input: LinearSurface, edit: Edit, hardware: boolean, draft: boolean, link?: NoiseLink) => {
    if (source?.deref() !== input) {
      // Only a restored pass can belong to a new worker's first grid.
      if (source || (selected && geometry(selected.input) !== geometry(input))) selected = undefined
      source = new WeakRef(input)
      recent.clear()
      bytes = 0
    }
    const d = edit.develop
    const key = denoiseKey(edit, hardware, link?.adapter)
    if (key) input = selected?.key === key ? selected.input : take(key) ?? (await networkInput(input, edit, link)).input
    if (!draft && key !== selected?.key) {
      if (selected) remember(selected.key, selected.input)
      selected = key ? { key, input } : undefined
    }
    if (!d) return { input, edit }
    const base = input
    const { profile, recover, fbdd, model, ...filters } = d
    if (hasNoise(d) || d.blotches || hasMicro(d)) {
      const signature = JSON.stringify([key, fbdd, recover, filters])
      input = take(signature) ?? developPrecision(input, d)
      remember(signature, input)
    }
    // With room for one pass, retain the model output over a cheap filter.
    if (draft && key && key !== selected?.key) remember(key, base)
    // Highlight compression and profiles stay downstream of denoising.
    return { input, edit: { ...edit, develop: { ...developDefaults, profile, recover, fbdd, model } } }
  }
  return Object.assign(prepare, {
    denoised: () => selected,
    bytes: () => bytes,
    resize,
  })
}
