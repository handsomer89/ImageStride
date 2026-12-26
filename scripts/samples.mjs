// Materialize only the repository's public, parameter-only practice files.
// It is safe to run after packaging. Never inspect a user catalog or image.
import assert from 'node:assert/strict'
import { readFile, writeFile, realpath, mkdir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parsePack, parseCode, shareCode } from '../src/core/presets/exchange.ts'
import { serializePreset, parsePresetFile } from '../src/core/presetFiles.ts'
import { xmpExport } from '../src/core/presets/xmpExport.ts'
import { saveWorkflow, readWorkflow, workflows } from '../src/engine/generation/workflow.ts'

const root = await realpath(fileURLToPath(new URL('../', import.meta.url)))
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
assert.match(version, /^\d+\.\d+\.\d+$/)
const path = join('release', version, 'samples')
const dir = join(root, path)
await mkdir(dir, { recursive: true })
assert.equal(relative(root, await realpath(dir)), path)
const pack = await readFile(join(root, 'docs/examples/ImageStride-Wedding.ispack'), 'utf8')
const entries = await parsePack(pack)
assert.equal(entries.length, 4)
const code = await shareCode(entries)
assert.deepEqual(await parseCode(code), entries)
const single = serializePreset(entries[0].preset)
assert.deepEqual(parsePresetFile('练习.islook', single).preset, entries[0].preset)
const { text: xmp } = xmpExport(entries[0].preset)
assert.ok(xmp && parsePresetFile('练习.xmp', xmp).xmp)
const files = [
  ['ImageStride-Wedding.ispack', pack],
  ['ImageStride-Wedding.islook', single],
  ['ImageStride-Wedding-IS1.txt', code + '\n'],
  ['ImageStride-Wedding.xmp', xmp],
]
for (const [file, name] of [
  ['Sky', '晚霞天空'],
  ['Wardrobe', '服装换色'],
  ['Flower', '添加花饰'],
]) {
  const item = workflows.find((w) => w.name === name)
  assert.ok(item)
  const payload = saveWorkflow({ ...item, resolution: 768, random: false, seed: 42 })
  assert.equal(readWorkflow(payload).name, name)
  files.push(['ImageStride-' + file + '.isflow', payload])
}
for (const [filename, text] of files) {
  assert.ok(!/data:image|[a-zA-Z]:\\\\|\.safetensors|file:\/\//.test(text))
  await writeFile(join(dir, filename), text)
}
console.log('已校验并生成', files.length, '份不含图像和权重的示例', dir)
