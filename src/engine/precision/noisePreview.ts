import type { Edit } from '../../core/model.ts'
import { developDefaults, hasNoise, hasMicro } from '../develop/settings.ts'
import { developPrecision } from './noise.ts'
import { networkInput, type NoiseLink } from './noiseNetwork.ts'
import { makeProxy } from './proxy.ts'
import type { LinearSurface } from './surface.ts'

type Cached = { key: string; input: LinearSurface }

// One closure per selected source and RAW decode variant. Never re-run a
// model or bilateral filter during unrelated grading / geometry changes.
// Keep only the current RGB16 proxy at each stage and interaction size.
export function previewNoise() {
  const network: (Cached | undefined)[] = []
  const classic: (Cached | undefined)[] = []
  return async (input: LinearSurface, edit: Edit, hardware: boolean, draft: boolean, link?: NoiseLink) => {
    const d = edit.develop
    const index = draft ? 1 : 0
    // Drop both temporary stages even if the committed model is unchanged.
    // Keep the stable result so finishing a colour drag needs no inference.
    if (!draft) {
      network[1] = undefined
      classic[1] = undefined
    }
    const key = d?.neural ? JSON.stringify([d.model ?? 'denoise', d.neural, hardware]) : ''
    if (key) {
      if (network[index]?.key !== key) {
        const stable = network[0]
        if (draft && stable?.key === key) {
          input = makeProxy(stable.input, Math.max(input.width, input.height))
        } else {
          input = (await networkInput(input, edit, link)).input
        }
        network[index] = { key, input }
      } else input = network[index].input
    } else network.length = 0

    if (!d) {
      classic.length = 0
      return { input, edit }
    }
    const { profile, recover, fbdd, model, ...filters } = d
    if (hasNoise(d) || d.blotches || hasMicro(d)) {
      const signature = JSON.stringify([key, filters])
      if (classic[index]?.key !== signature)
        classic[index] = { key: signature, input: developPrecision(input, d) }
      input = classic[index].input
    } else classic.length = 0
    // Keep profile application and highlight compression in their normal
    // position, after all denoise passes and before display conversion.
    return { input, edit: { ...edit, develop: { ...developDefaults, profile, recover, fbdd, model } } }
  }
}
