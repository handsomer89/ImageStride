// Materialize only the repository's public, parameter-only practice files.
// It is safe to run after packaging. Never inspect a user catalog or image.
import assert from 'node:assert/strict'
import { readFile, writeFile, realpath, mkdir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parsePack, parseCode, serializePack, shareCode } from '../src/core/presets/exchange.ts'
import { lookGroups } from '../src/core/presets/catalog.ts'
import { presetIncludes, selectPresetParts } from '../src/core/presets/capture.ts'
import { serializePreset, parsePresetFile } from '../src/core/presetFiles.ts'
import { xmpExport } from '../src/core/presets/xmpExport.ts'
import { saveWorkflow, readWorkflow, workflows } from '../src/engine/generation/workflow.ts'

const root = await realpath(fileURLToPath(new URL('../', import.meta.url)))
const args = process.argv.slice(2)
assert.ok(
  args.length === 0 || (args.length === 1 && args[0] === '--refresh-portrait'),
  '更新仓库中的人像示例包请用 npm run samples -- --refresh-portrait',
)
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
assert.match(version, /^\d+\.\d+\.\d+$/)
const path = join('release', version, 'samples')
const dir = join(root, path)
await mkdir(dir, { recursive: true })
assert.equal(relative(root, await realpath(dir)), path)
const examples = await realpath(join(root, 'docs', 'examples'))
assert.equal(relative(root, examples), join('docs', 'examples'))
const pack = await readFile(join(examples, 'ImageStride-Wedding.ispack'), 'utf8')
const entries = await parsePack(pack)
assert.equal(entries.length, 4)
const code = await shareCode(entries)
assert.deepEqual(await parseCode(code), entries)
const single = serializePreset(entries[0].preset)
assert.deepEqual(parsePresetFile('练习.islook', single).preset, entries[0].preset)
// The public practice XMP is the same resource across builds. Keep its
// original 0.6 identifier here only. Interactive exports still get fresh IDs.
const { text: generatedXmp } = xmpExport(entries[0].preset)
const xmp = generatedXmp?.replace(/crs:UUID="[0-9A-F]{32}"/, 'crs:UUID="25C55D3311714C25BC9D50AD952E07F8"')
assert.ok(xmp && parsePresetFile('练习.xmp', xmp).xmp)
const files = [
  ['ImageStride-Wedding.ispack', pack],
  ['ImageStride-Wedding.islook', single],
  ['ImageStride-Wedding-IS1.txt', code + '\n'],
  ['ImageStride-Wedding.xmp', xmp],
]

// Keep the 0.6 wedding exercise unchanged. The new pack is a snapshot of the
// built-ins and a few useful combinations, independent of translated labels
// on the user's own shelf. No photo-specific analysis is needed to build it.
const catalog = new Map(lookGroups.flatMap(({ presets }) => presets.map((p) => [p.name, p])))
function look(name) {
  const p = catalog.get(name)
  assert.ok(p, '找不到「' + name + '」，请更新练习包的配方来源')
  return p
}

function combine(first, second) {
  const { name: firstName, values: firstValues, portrait: firstPortrait, ...firstSettings } = look(first)
  const { name: secondName, values: secondValues, portrait: secondPortrait, ...secondSettings } = look(second)
  const merge = (left, right) => {
    for (const key of Object.keys(left)) {
      if (Object.hasOwn(right, key))
        assert.deepEqual(left[key], right[key], firstName + ' 和 ' + secondName + ' 的 ' + key + ' 参数冲突')
    }
    return { ...left, ...right }
  }
  return {
    values: merge(firstValues, secondValues),
    ...merge(firstSettings, secondSettings),
    ...(firstPortrait || secondPortrait
      ? { portrait: merge(firstPortrait ?? {}, secondPortrait ?? {}) }
      : {}),
  }
}

const red = look('红幕双人精修')
const keepShape = presetIncludes(red).filter((section) => !['五官', '身形', '液化保护'].includes(section))
const sources = [
  ['红幕双人', red],
  ['暖灯婚宴', look('暖灯婚宴精修')],
  ['高感婚宴', look('高感婚宴精修')],
  ['白纱仪式', look('仪式白纱精修')],
  ['自然合照', look('合照自然精修')],
  ['户外柔光', look('户外人像柔光')],
  ['红幕原比例', selectPresetParts(red, keepShape)],
  ['眉眼与微笑', combine('眉眼有神', '自然微笑')],
  ['脸型与肩颈', combine('自然脸型', '肩颈舒展')],
  ['西装与半身', combine('深色西装', '半身挺拔')],
  ['白纱与发丝', combine('白纱透亮', '发丝层次')],
  ['站姿与衣褶', combine('站姿修长', '衣物去皱')],
]
const reserved = new Set([...catalog.keys(), ...entries.map((entry) => entry.preset.name)])
const portraitEntries = sources.map(([label, preset], index) => {
  const name = String(index + 1).padStart(2, '0') + ' · ' + label
  assert.ok(!reserved.has(name), '练习预设重名 ' + name)
  reserved.add(name)
  return { folder: index < 6 ? '人像练习 · 全套' : '人像练习 · 组合', preset: { ...preset, name } }
})
const portrait = (await serializePack(portraitEntries)) + '\n'
assert.deepEqual(await parsePack(portrait), portraitEntries)
assert.doesNotMatch(
  portrait,
  /"(?:landmarks|people|bodies|patches|payload|custom|freeze|libraryId|thumb|path|history|image|data|lut)"\s*:|data:image|https?:|file:\/\/|\.safetensors/i,
)
const portraitCode = await shareCode(portraitEntries)
assert.deepEqual(await parseCode(portraitCode), portraitEntries)
const portraitSingle = serializePreset(portraitEntries[0].preset)
assert.deepEqual(parsePresetFile('红幕.islook', portraitSingle).preset, portraitEntries[0].preset)
const portraitFile = join(examples, 'ImageStride-Portrait.ispack')
if (args.includes('--refresh-portrait')) await writeFile(portraitFile, portrait)
if ((await readFile(portraitFile, 'utf8').catch(() => null)) !== portrait)
  throw Error('人像练习包与内置配方不同，请运行 npm run samples -- --refresh-portrait 重新生成。')
files.push(
  ['ImageStride-Portrait.ispack', portrait],
  ['ImageStride-Portrait.islook', portraitSingle],
  ['ImageStride-Portrait-IS1.txt', portraitCode + '\n'],
)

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
