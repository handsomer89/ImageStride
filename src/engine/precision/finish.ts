import type { Edit } from '../../core/model.ts'
import { finishPass, groupActive, hasFinish } from '../finishing/index.ts'
import { finishTables, levelValue } from '../finishing/tables.ts'
import { colorParameters, fromDisplay, toDisplay } from './color.ts'

// Called after colorPipeline has prepared the shared transfer tables.
// Levels operate on continuous sRGB values, not the nearest input byte.
// Post exposure is always a linear gain independent of the main EV mode.
export function precisionFinish(edit: Edit) {
  const v = edit.finish
  if (!v || !hasFinish(v)) return
  const { levels, post } = v
  const channels = [levels.red, levels.green, levels.blue]
  const level = groupActive.levels(v)
    ? (x: number, c: number) => levelValue(levelValue(x, channels[c]), levels.rgb)
    : (x: number) => x
  const { red, green, blue } = colorParameters({
    ...edit,
    softExposure: false,
    values: { ...edit.values, ...post },
  })
  const gains = [red, green, blue]
  const gain = post.exposure || post.temp || post.tint
    ? (x: number, c: number) => gains[c] === 1 ? x : toDisplay(fromDisplay(x) * gains[c])
    : undefined
  return finishPass(finishTables(v), { level, gain })
}
