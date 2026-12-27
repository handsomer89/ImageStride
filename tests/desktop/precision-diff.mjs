// Measure only the union of the two edited regions. Otherwise identical
// background pixels can hide a meaningful change in clothing colour.
// node tests/desktop/precision-diff.mjs .local/precision-xxxxxx
import assert from 'node:assert/strict'
import { readFile, realpath } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'

const root = await realpath(fileURLToPath(new URL('../../', import.meta.url)))
const dir = await realpath(process.argv[2])
assert.match(relative(root, dir).replaceAll('\\', '/'), /^\.local\/precision-[\w-]+$/)

async function pixels(name) {
  const file = join(dir, name + '.png')
  assert.equal(await realpath(file), file)
  const image = PNG.sync.read(await readFile(file))
  assert.deepEqual([image.width, image.height], [1536, 1024])
  return image.data
}
const [source, int8, int4, staged] = await Promise.all(
  ['original', 'classic', 'neural', 'hybrid'].map(pixels),
)
function compare(a, b) {
  let union = 0,
    changed = 0,
    peak = 0,
    total = 0
  const first = [0, 0, 0],
    second = [0, 0, 0]
  for (let i = 0; i < source.length; i += 4) {
    const original = source.readUInt32LE(i)
    const left = a.readUInt32LE(i)
    const right = b.readUInt32LE(i)
    if (left === original && right === original) continue
    union++
    if (left !== right) changed++
    for (let c = 0; c < 3; c++) {
      const diff = Math.abs(a[i + c] - b[i + c])
      total += diff
      peak = Math.max(peak, diff)
      first[c] += a[i + c]
      second[c] += b[i + c]
    }
  }
  assert.ok(union > 0)
  const meanRGB = (values) => values.map((v) => Number((v / union).toFixed(2)))
  return {
    union,
    changed,
    peak,
    mae: Number((total / (3 * union)).toFixed(4)),
    left: meanRGB(first),
    right: meanRGB(second),
  }
}
console.log('INT8 / INT4', compare(int8, int4))
console.log('INT4 / INT4 分段', compare(int4, staged))
