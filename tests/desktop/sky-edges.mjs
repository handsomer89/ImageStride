// Fixed regions on the bundled summer demo with the pink sunset template.
// These colour checks do not generalize to a blue replacement sky.
import assert from 'node:assert/strict'

export function skyEdges(base, img) {
  assert.deepEqual([base.width, base.height, img.width, img.height], [1536, 1024, 1536, 1024])
  const original = base.data,
    result = img.data
  const inspect = (x0, y0, x1, y1) => {
    const score = { blueBefore: 0, blueAfter: 0, dark: 0, darkChanged: 0 }
    const blue = (a, p) => a[p + 2] - a[p] > 25 && a[p + 2] > a[p + 1] && a[p + 1] > a[p] + 10
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const p = (y * base.width + x) * 4
        if (blue(original, p) && original[p + 2] > 100) {
          score.blueBefore++
          if (blue(result, p)) score.blueAfter++
        }
        if (original[p + 1] < 72) {
          score.dark++
          if (original.readUInt32LE(p) !== result.readUInt32LE(p)) score.darkChanged++
        }
      }
    return score
  }
  return { right: inspect(963, 107, 1088, 246), crown: inspect(544, 0, 1220, 484) }
}
