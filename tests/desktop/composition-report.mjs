// Combine the outputs of generation-layers and generation-variants for
// inspection. These test jobs only process the public built-in demo.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { join, dirname, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { report } from './effect-report.mjs'

const root = await realpath(fileURLToPath(new URL('../../', import.meta.url)))
const local = await realpath(join(root, '.local'))
assert.equal(relative(root, local), '.local')
async function fixture(folder, file, prefix) {
  const path = await realpath(join(folder, file))
  const item = relative(local, dirname(path))
  assert.ok(item.startsWith(prefix + '-') && !item.includes(sep))
  const result = PNG.sync.read(await readFile(path))
  assert.deepEqual([result.width, result.height], [1536, 1024])
  return result
}
const [layers, other, sky = layers] = process.argv.slice(2)
if (!layers || !other) throw Error('请传入 native-layers 和 variants 两个独立样片目录。')
const source = PNG.sync.read(await readFile(join(root, 'src/assets/summer.png')))
const alternatives = await Promise.all([
  fixture(other, 'background.png', 'variants'),
  fixture(sky, 'sky-composite.png', 'native-layers'),
  fixture(layers, 'export-insert.png', 'native-layers'),
])
// The clothing and flower placement may change. The central face is protected.
for (const alt of alternatives) {
  for (let y = 345; y < 402; y++)
    for (let x = 817; x < 898; x++) {
      const i = (y * source.width + x) * 4
      assert.equal(alt.data.readUInt32LE(i), source.data.readUInt32LE(i))
    }
}
const out = await mkdtemp(join(local, 'composition-'))
const names = ['original', 'classic', 'neural', 'hybrid']
for (const [i, img] of [source, ...alternatives].entries())
  await writeFile(join(out, names[i] + '.png'), PNG.sync.write(img))
await report(
  out,
  source,
  alternatives,
  ['影棚布景', '晚霞天空', '添加花饰'],
  '千问 2.1 Turbo INT8 · 独立生成的三次编辑。放大看发梢的透光和边缘，花饰位于原图左下。框选的人脸中心区域像素不变。',
  { x: 0.64, y: 0.17 },
)
