import type { Edit } from '../../core/model.ts'
import { denoiseKey, developDefaults, hasNoise, hasMicro } from '../develop/settings.ts'
import { developPrecision } from './noise.ts'
import { networkInput, type NoiseLink } from './noiseNetwork.ts'
import { makeProxy } from './proxy.ts'
import type { LinearSurface } from './surface.ts'

export type CachedNoise = { key: string; input: LinearSurface }

function geometry(input: LinearSurface) {
  return [input.width, input.height, input.scale, input.transfer, input.protect].join('/')
}

// One closure per source revision and decode variant. Only committed passes
// enter the short history. The currently selected AI pass is separately
// accounted for by the workspace and is the only pass allowed to park.
export function previewNoise(restored?: CachedNoise) {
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
  let draftAiKey = '', draftClassicKey = ''
  // Checking identity must not keep an obsolete smaller proxy alive during a full pass.
  let draftSource: WeakSet<LinearSurface> | undefined
  let promotable = false
  const prepare = async (input: LinearSurface, edit: Edit, hardware: boolean, draft: boolean, link?: NoiseLink) => {
    const d = edit.develop
    const size = geometry(input)
    const key = denoiseKey(edit, hardware, link?.adapter)
    const id = 'ai/' + size + '/' + key
    const sameSource = draftSource?.has(input)
    let completed: LinearSurface | undefined
    if (!draft) {
      take('draft-ai')
      const last = take('draft-classic')
      if (promotable && sameSource && !key) completed = last
    }
    // An intervening edit can end eligibility without evicting the A/B/A drag slot.
    promotable = false
    if (key) {
      if (selected?.key === key && geometry(selected.input) === size) input = selected.input
      // An exact history hit stays charged to history during the gesture.
      else if (draft && recent.has(id)) input = recent.get(id)!
      else {
        const hit = draft ? draftAiKey === id && take('draft-ai') : take(id)
        if (hit) input = hit
        else if (draft && selected?.key === key && selected.input.width >= input.width &&
          selected.input.height >= input.height && selected.input.scale === input.scale &&
          selected.input.transfer === input.transfer && selected.input.protect === input.protect) {
          input = makeProxy(selected.input, Math.max(input.width, input.height))
        } else input = (await networkInput(input, edit, link)).input
        if (draft) {
          draftAiKey = id
          remember('draft-ai', input)
        }
      }
    }
    if (!draft && (!key || selected?.input !== input)) {
      if (selected) remember('ai/' + geometry(selected.input) + '/' + selected.key, selected.input)
      selected = key ? { key, input } : undefined
    }
    if (!d) return { input, edit }
    const { profile, recover, fbdd, model, ...filters } = d
    if (hasNoise(d) || d.blotches || hasMicro(d)) {
      const signature = JSON.stringify([size, key, fbdd, recover, filters])
      const hit = take(signature)
      if (hit || !draft) {
        // Promote only the finished RGB16 pass. The worker still renders the committed edit.
        input = hit ?? (draftClassicKey === signature ? completed : undefined) ?? developPrecision(input, d)
        remember(signature, input)
      } else {
        const classic = !key && !hasMicro(d)
        const last = (!classic || sameSource) && draftClassicKey === signature && take('draft-classic')
        const result = last || developPrecision(input, d)
        draftSource = classic ? new WeakSet([input]) : undefined
        promotable = classic
        input = result
        draftClassicKey = signature
        remember('draft-classic', input)
      }
    }
    // Highlight compression and profiles stay downstream of denoising.
    return { input, edit: { ...edit, develop: { ...developDefaults, profile, recover, fbdd, model } } }
  }
  return Object.assign(prepare, {
    denoised: () => selected,
    bytes: () => bytes,
    resize,
  })
}
