// node tests/desktop/sky-report.mjs <early> <refined> <current>
// Pass three distinct generation-layers workspace folders for the built-in
// template. This offline report never invokes a generator or exports a photo.
import assert from 'node:assert/strict'
import { readFile, writeFile, realpath, mkdtemp } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { PNG } from 'pngjs'
import { root } from './session.mjs'
import { report } from './effect-report.mjs'
import { skyEdges } from './sky-edges.mjs'

const local = await realpath(join(root, '.local'))
assert.equal(relative(await realpath(root), local), '.local')
const args = process.argv.slice(2)
assert.equal(args.length, 3)
const source = PNG.sync.read(await readFile(join(root, 'src/assets/summer.png')))
const frames = await Promise.all(
  args.map(async (dir) => {
    const path = await realpath(join(dir, 'sky-composite.png'))
    assert.match(relative(local, path).replaceAll('\\', '/'), /^native-layers-[\w-]+\/sky-composite\.png$/)
    return PNG.sync.read(await readFile(path))
  }),
)
const scores = frames.map((frame) => skyEdges(source, frame))
const out = await mkdtemp(join(local, 'sky-edges-'))
const labels = ['初版', '补足晴空间隙', '补足晴空与浅云']
for (const [index, key] of ['original', 'classic', 'neural', 'hybrid'].entries()) {
  await writeFile(join(out, key + '.png'), PNG.sync.write([source, ...frames][index]))
}
await writeFile(join(out, 'measurement.json'), JSON.stringify(scores, null, 2))
await report(
  out,
  source,
  frames,
  labels,
  '同一张样片、晚霞模板、种子 42，调整选区后分别重新生成。右侧发梢蓝色残留像素为 ' +
    scores.map((s) => s.right.blueAfter).join('、') +
    '。第三栏是当前版本。',
  { x: 1050 / 1536, y: 175 / 1024 },
)
console.log('发丝对比', out, JSON.stringify(scores))
