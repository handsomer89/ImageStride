import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openLibrary } from '../../desktop/library.cjs'
import { blank, modified, scaledPreset, syncEdit, type Photo, type Preset } from '../../src/core/model.ts'
import { prepareChange, jumpTo, recordChange } from '../../src/core/photoHistory.ts'
import { parsePresetFile, serializePreset } from '../../src/core/presetFiles.ts'
import { capturePreset, selectPresetParts } from '../../src/core/presets/capture.ts'
import { parsePack, serializePack } from '../../src/core/presets/exchange.ts'
import { emptyShelf, initializePresets, stack, userItems } from '../../src/core/presets/library.ts'
import { xmpExport } from '../../src/core/presets/xmpExport.ts'
import type { CurvePoint, Curves } from '../../src/engine/curves.ts'
import { labelList, matchingItems } from '../../src/features/presets/display.ts'
import { describePart } from '../../src/features/presets/effectContents.ts'
import { changeLanguage } from '../../src/i18n/index.ts'

const luma: CurvePoint[] = [[0, 0], [64, 46], [192, 212], [255, 255]]
const rgb: CurvePoint[] = [[0, 3], [255, 250]]
const curve = (curves: Curves): Preset => ({ name: '暮光', values: {}, curves })

test('明度可单独保存、按曲线组选择、缩放强度和打包，恒等曲线不进入新预设', async () => {
  const edit = { ...blank(), curves: { luma, red: [[0, 0], [80, 80], [255, 255]] as CurvePoint[] } }
  const preset = capturePreset(edit, '暮光')
  assert.deepEqual(preset, curve({ luma }))
  assert.notEqual(preset.curves!.luma![1], luma[1])
  assert.deepEqual(selectPresetParts(preset, ['曲线']), preset)
  assert.equal(selectPresetParts(preset, ['基础调色']).curves, undefined)
  assert.equal(scaledPreset(preset, 0).curves, undefined)
  assert.deepEqual(stack({ preset, strength: 50 })?.curves?.luma, [[0, 0], [64, 55], [192, 202], [255, 255]])
  assert.deepEqual(parsePresetFile('look.islook', serializePreset(preset)).preset, preset)
  const entries = [{ folder: '实拍', preset }, { folder: '旧版', preset: curve({ rgb }) }]
  assert.deepEqual(await parsePack(await serializePack(entries)), entries)
  assert.equal(capturePreset({ ...blank(), curves: { luma: edit.curves.red } }, '中性').curves, undefined)
})

test('明度沿用原生预设点数、顺序、精度与字段限制，旧预设不增加任何通道', () => {
  const old = curve({ rgb, blue: [[0, 0], [235, 255]] })
  const parse = (preset: unknown) => parsePresetFile('look.islook', JSON.stringify({
    format: 'ImageStride', version: 2, preset,
  })).preset
  assert.deepEqual(parse(old), old)
  const { library, shelf } = initializePresets({ projects: [], active: '', presets: [old] }, emptyShelf())
  assert.deepEqual(library.presets.at(-1), old)
  assert.equal(initializePresets(library, shelf).library, library)
  for (const points of [
    [[1, 2]], [[0, 80], [0, 90]], [[6, 30], [5, 40]], [[0, 1], [255, 256]],
    [[0, 0], [255, 80.5]], [[0, 5, 'private'], [255, 255]], Array(257).fill([0, 0]),
  ]) assert.throws(() => parse({ ...old, curves: { luma: points } }))
  assert.throws(() => parse({ ...old, curves: { luma, lumaProfile: 'unknown' } }), /未支持/)
})

test('中英文预设搜索和效果明细以 RGB、明度、红绿蓝排列，保留用户名称', t => {
  t.after(() => changeLanguage('zh-CN'))
  const current = curve({ blue: rgb, red: rgb, green: rgb, luma, rgb })
  const shelf = emptyShelf()
  const items = userItems([current, curve({ rgb })], shelf)
  assert.deepEqual(describePart(current), ['RGB 2 个点', '明度曲线 4 个点', '红 2 个点', '绿 2 个点', '蓝 2 个点'])
  assert.deepEqual(matchingItems('mine', items, shelf, 'color', '明度'), [items[0]])
  changeLanguage('en-US')
  assert.deepEqual(matchingItems('mine', items, shelf, 'color', 'luma curve'), [items[0]])
  assert.equal(describePart(current)[1], 'Luma curve · 4 points')
  assert.equal(labelList(xmpExport(current).skipped), 'Luma curve')
  assert.equal(current.name, '暮光')
})

test('XMP 仅交换四种标准点曲线，明确跳过明度，单独明度不生成空 XMP', () => {
  const only = xmpExport(curve({ luma }))
  assert.equal(only.text, undefined)
  assert.deepEqual(only.included, [])
  assert.deepEqual(only.skipped, ['明度曲线'])
  assert.equal(labelList(only.skipped), '明度曲线')
  const standard: Curves = { rgb, red: [[0, 1], [255, 253]], green: [[0, 0], [255, 250]], blue: [[0, 4], [255, 240]] }
  const packet = xmpExport(curve({ ...standard, luma }))
  assert.deepEqual(packet.skipped, ['明度曲线'])
  assert.deepEqual(packet.included, ['曲线'])
  assert.ok(packet.text)
  assert.doesNotMatch(packet.text, /Luma|明度|64, 46/)
  const foreign = packet.text.replace('</rdf:Description>', '<crs:ToneCurvePV2012Luma>vendor</crs:ToneCurvePV2012Luma></rdf:Description>')
  const read = parsePresetFile('portable.xmp', foreign)
  assert.deepEqual(read.preset.curves, standard)
  assert.deepEqual(read.skipped, ['ToneCurvePV2012Luma'])
})

test('批量复制按整组保护，更新导出标记，撤销重做和 SQLite 重开保留各张曲线', async t => {
  const photo = (id: string): Photo => ({
    id, name: id, width: 32, height: 24, thumb: 'data:image/png;base64,AA==', edit: blank(), exported: true,
  })
  const [source, old, manual] = ['summer-0', 'summer-1', 'summer-2'].map(photo)
  source.edit.curves = { luma }
  old.edit.curves = { rgb }
  manual.edit = { ...blank(), curves: { rgb, luma: [[0, 5], [240, 255]] }, manualCurves: true }
  assert.equal(modified(source.edit), true)
  const project = { id: 'work', name: '测试', photos: [source, old, manual], current: source.id }
  const library = { projects: [project], active: project.id, presets: [curve({ luma })] }
  const change = prepareChange(project, library, '同步曲线', p => p === source ? p :
    { ...p, edit: syncEdit(source.edit, p.edit, [], true, false, true) })!
  assert.deepEqual(change.action.before, [old])
  assert.deepEqual(change.photos[1].edit.curves, { luma })
  assert.equal(change.photos[1].exported, false)
  assert.equal(change.photos[2], manual)
  assert.deepEqual(syncEdit(source.edit, manual.edit, [], false, false, true).curves, { luma })
  assert.equal(syncEdit(source.edit, old.edit, [], false).curves, old.edit.curves)
  const histories = new Map()
  recordChange(histories, change.action)
  const active = { ...project, photos: change.photos, current: old.id }
  const undo = jumpTo(histories, active, 0)!
  assert.deepEqual(undo, project.photos)
  const redo = jumpTo(histories, { ...active, photos: undo }, 1)!
  assert.deepEqual(redo, change.photos)
  const dir = await mkdtemp(join(tmpdir(), 'stride-luma-'))
  const open = () => openLibrary(join(dir, 'test.db'), { rawExtensions: [] })
  let db = open()
  t.after(async () => {
    await db.close()
    await rm(dir, { recursive: true, force: true })
  })
  db.save(library)
  await db.close()
  db = open()
  assert.deepEqual(db.load().projects[0].photos[1].edit.curves, { rgb })
  db.save({ ...library, projects: [{ ...project, photos: redo }] })
  await db.close()
  db = open()
  const restored = db.load()
  assert.deepEqual(restored.presets, library.presets)
  assert.deepEqual(restored.projects[0].photos, redo)
})
