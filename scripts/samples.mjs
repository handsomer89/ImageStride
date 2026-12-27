// Materialize the public practice recipes under the current local release.
// All previews come from the bundled practice portrait. No catalog, model,
// network or user-supplied photo is needed to build these files.
import assert from 'node:assert/strict'
import { readFile, writeFile, realpath, mkdir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { hubCode, parseHubCode } from '../src/core/hub.ts'
import { parsePack, serializePack } from '../src/core/presets/exchange.ts'
import { lookGroups } from '../src/core/presets/catalog.ts'
import { validPreview } from '../src/core/presets/preview.ts'
import { serializePreset, parsePresetFile } from '../src/core/presetFiles.ts'
import { xmpExport } from '../src/core/presets/xmpExport.ts'
import { saveWorkflow, readWorkflow, workflows } from '../src/engine/generation/workflow.ts'

const root = await realpath(fileURLToPath(new URL('../', import.meta.url)))
assert.equal(process.argv.length, 2, '请使用 npm run samples 生成本地练习文件。')
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
assert.match(version, /^\d+\.\d+\.\d+$/)
const path = join('release', version, 'samples')
const dir = join(root, path)
await mkdir(dir, { recursive: true })
assert.equal(relative(root, await realpath(dir)), path)

const presets = lookGroups.flatMap((group) => group.presets)
const catalog = new Map(presets.map((p) => [p.name, p]))
const files = new Map()
const used = new Set()
assert.equal(presets.length, 7)
assert.equal(workflows.length, 6)

async function exercise(file, folder, names) {
  const entries = names.map((name) => {
    const source = catalog.get(name)
    assert.ok(source && validPreview(source.preview), '缺少内置预设或预览图「' + name + '」')
    assert.ok(!used.has(name))
    used.add(name)
    // The IS2 address belongs to the shared original, not this local copy.
    const { hubCode: _code, ...recipe } = source
    return { folder, preset: { ...recipe, name: '练习 · ' + name } }
  })
  const pack = await serializePack(entries)
  assert.deepEqual(await parsePack(pack), entries)
  const first = entries[0].preset
  const single = serializePreset(first)
  assert.deepEqual(parsePresetFile('练习.islook', single).preset, first)
  files.set(file + '.ispack', pack)
  files.set(file + '.islook', single)
  return first
}

await exercise('Portrait', '人像练习', ['合照自然精修', '轻修留纹', '人像精修'])
const tone = await exercise('Tone', '色调练习', ['晨雾白纱', '落日余温', '奶油柔光', '经典黑白'])
assert.equal(used.size, catalog.size)

// A stable identifier only for this practice conversion. Interactive XMP
// exports still get a new UUID every time.
const xmp = xmpExport(tone).text?.replace(
  /crs:UUID="[0-9A-F]{32}"/,
  'crs:UUID="1B92DE97EF274ABF99B6FA13125A3F6E"',
)
assert.ok(xmp)
const imported = parsePresetFile('ImageStride-Tone.xmp', xmp)
assert.ok(imported.xmp && imported.preset.name === tone.name)
assert.equal(imported.preset.values.exposure, tone.values.exposure)
assert.doesNotMatch(xmp, /data:image|preview/)
files.set('Tone.xmp', xmp)

// These are versioned addresses. Verify syntax and the catalog mapping
// offline. Resolving the address in the app requires a hub or cached entry.
for (const [file, name, id] of [
  ['Group', '合照自然精修', 'group-portrait'],
  ['Skin', '轻修留纹', 'natural-skin'],
]) {
  const code = catalog.get(name).hubCode
  assert.equal(code, hubCode({ kind: 'preset', id, version: 1 }))
  assert.deepEqual(parseHubCode(code), { kind: 'preset', id, version: 1 })
  files.set(file + '-IS2.txt', code)
}

for (const [file, mode] of [
  ['Light', 'edit'],
  ['Studio', 'background'],
  ['Flower', 'insert'],
]) {
  const item = workflows.find((w) => w.mode === mode)
  assert.ok(item)
  const workflow = { ...item, resolution: 768, random: false, seed: 42 }
  const data = saveWorkflow(workflow)
  assert.deepEqual(readWorkflow(data), workflow)
  files.set(file + '.isflow', data)
}

assert.equal(files.size, 10)
for (const [filename, text] of files) {
  assert.doesNotMatch(
    text,
    /"(?:landmarks|people|bodies|patches|payload|custom|freeze|libraryId|thumb|path|history|image|hubCode)"\s*:|[a-z]:\\\\|\.safetensors|file:\/\//i,
  )
  await writeFile(join(dir, 'ImageStride-' + filename), text + '\n')
}
console.log('已校验并生成', files.size, '份练习文件，含 7 款基础预设、2 条共享口令和 3 个工作流。', dir)
