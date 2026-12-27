import type { Size } from './geometry.ts'
import { ratios, type Workflow } from './workflow.ts'

// The sampler rounds both axes to a 32 px grid. Each supported aspect is
// already in lowest terms, so the largest whole multiple loses the least area.
export function drawCrop(size: Size, aspect: Workflow['aspect']) {
  if (
    !Object.hasOwn(ratios, aspect) ||
    !Number.isSafeInteger(size.width) ||
    !Number.isSafeInteger(size.height)
  )
    throw Error('画幅尺寸无效')
  const [w, h] = aspect.split(':').map(Number)
  const multiple = Math.floor(Math.min(size.width / w, size.height / h))
  if (multiple < 1) throw Error('生成图像太小，无法裁出所选比例')
  const width = multiple * w
  const height = multiple * h
  return {
    x: Math.floor((size.width - width) / 2),
    y: Math.floor((size.height - height) / 2),
    width,
    height,
  }
}
