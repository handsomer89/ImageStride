import type { Preset } from '../model.ts'
import { colorNames, type Mixer } from '../../engine/mixer.ts'
import { developDefaults, type DevelopSettings } from '../../engine/develop/settings.ts'
import { lightingPreset, type LightKind } from '../../engine/lighting/settings.ts'

export type LookGroup = { name: string; presets: Preset[] }
type Hsl = Partial<Record<(typeof colorNames)[number], [number, number, number]>>

export function hsl(changes: Hsl): Mixer {
  return colorNames.map((name) => {
    const [hue, sat, lum] = changes[name] ?? [0, 0, 0]
    return { hue, sat, lum }
  })
}

export const detail = (values: Partial<DevelopSettings>) => ({ ...developDefaults, ...values })
export const light = (kind: LightKind, strength: number) => ({ ...lightingPreset(kind), strength })

export function recipe(
  name: string,
  values: Preset['values'],
  extra: Omit<Preset, 'name' | 'values'> = {},
): Preset {
  return { name, values, ...extra }
}
