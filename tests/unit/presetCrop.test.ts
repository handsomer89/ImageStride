import assert from 'node:assert/strict'
import test from 'node:test'
import {
  blank,
  isManual,
  markManualChanges,
  scaledPreset,
  sizeOf,
  syncEdit,
  transform,
  type Photo,
  type Preset,
} from '../../src/core/model.ts'
import {
  capturePreset,
  captureOmissions,
  presetIncludes,
  presetKeywords,
  selectPresetParts,
} from '../../src/core/presets/capture.ts'
import { applyCropRatio, captureRatio, ratioLabel, validCropRatio } from '../../src/core/presets/cropRatio.ts'
import { parsePresetFile, serializePreset } from '../../src/core/presetFiles.ts'
import { parseCode, parsePack, serializePack, shareCode } from '../../src/core/presets/exchange.ts'
import { stack } from '../../src/core/presets/library.ts'
import { xmpExport } from '../../src/core/presets/xmpExport.ts'
import { chooseAspect, ratioFor } from '../../src/features/editor/canvas/aspects.ts'
import { full, reshape } from '../../src/features/editor/canvas/crop.ts'
import { exportFrame } from '../../src/features/export/exportLook.ts'
import { describePart } from '../../src/features/presets/effectContents.ts'

function frame(width = 1536, height = 1024): Photo {
  return {
    id: 'target',
    name: 'target.jpg',
    width,
    height,
    thumb: '',
    edit: blank(),
    exported: false,
    stars: 0,
    flag: false,
  }
}
const ratio = 4 / 5
const preset: Preset = { name: '四比五', values: {}, cropRatio: ratio }
const choice = { id: 'm/0/四比五', preset, protect: true }

test('整套默认跳过裁剪，勾选后仅记录旋转后画幅的实际宽高比，略去源框及所有空间信息', async () => {
  const source = frame(1024, 1536)
  source.edit.rotation = 1
  source.edit.mirror = true
  source.edit.crop = { x: 0.11, y: 0.125, w: 0.4, h: 0.75 }
  source.edit.spots.push({ x: 0.5, y: 0.3, r: 0.1 })
  const { width, height } = sizeOf(source, false)
  const options = { aspect: width / height }
  const before = structuredClone(source)
  assert.deepEqual(capturePreset(source.edit, preset.name, options), { name: preset.name, values: {} })
  assert.ok(captureOmissions(source.edit).includes('裁剪位置与范围'))
  const captured = capturePreset(source.edit, preset.name, { ...options, includeCrop: true })
  assert.deepEqual(captured, preset)
  assert.equal(captureRatio(options.aspect, null), 1.5)
  assert.equal(captureRatio(0, source.edit.crop), undefined)
  assert.deepEqual(presetIncludes(captured), ['裁剪比例'])
  assert.match(presetKeywords(captured), /4:5/)
  assert.match(describePart(captured).join(' '), /4∶5 · 竖图/)
  assert.equal(ratioLabel(1), '1∶1 · 方图')
  assert.equal(ratioLabel(16 / 9), '16∶9 · 横图')
  const file = serializePreset(captured)
  assert.doesNotMatch(file, /"(?:crop|x|y|w|h|rotation|mirror|width|height|spots|face|map)":/)
  assert.deepEqual(parsePresetFile('portrait.islook', file).preset, preset)
  const entries = [{ folder: '构图', preset }]
  assert.deepEqual(await parsePack(await serializePack(entries)), entries)
  assert.deepEqual(await parseCode(await shareCode(captured)), [{ preset }])
  assert.deepEqual(source, before)
})

test('比例字段拒绝零值、负值、无穷、超界值和包含坐标的对象，原生旧预设及 XMP 兼容', () => {
  for (const value of [
    NaN,
    Infinity,
    -Infinity,
    -1,
    0,
    1 / 65536,
    65536,
    '4:5',
    true,
    null,
    [],
    { w: 4, h: 5, x: 10 },
  ]) {
    assert.equal(validCropRatio(value), false)
    assert.throws(() => serializePreset({ ...preset, cropRatio: value as number }), /裁剪比例/)
    const text = JSON.stringify({
      format: 'ImageStride',
      version: 1,
      preset: { ...preset, cropRatio: value },
    })
    assert.throws(() => parsePresetFile('unsafe.islook', text), /裁剪比例/)
  }
  for (const value of [1 / 65535, 1, 1.329, 65535]) assert.ok(validCropRatio(value))
  const old: Preset = { name: '旧版', values: { temp: 4 } }
  assert.deepEqual(parsePresetFile('legacy.islook', serializePreset(old)).preset, old)
  const only = xmpExport(preset)
  assert.equal(only.text, undefined)
  assert.deepEqual(only.skipped, ['裁剪比例'])
  const mixed = xmpExport({ ...preset, values: { contrast: 17 } })
  assert.ok(mixed.text)
  assert.doesNotMatch(mixed.text, /Crop|cropRatio/)
  assert.ok(mixed.skipped.includes('裁剪比例'))
  const inbound = parsePresetFile(
    'from.xmp',
    mixed.text.replace(
      'crs:PresetType=',
      'crs:CropTop="0.3" crs:CropLeft="0.5" crs:HasCrop="True" crs:PresetType=',
    ),
  )
  assert.equal(inbound.preset.cropRatio, undefined)
  assert.ok(inbound.skipped.includes('CropTop'))
})

test('裁剪比例可单独勾选，强度只影响可缩放参数，组合取色彩侧的比例', () => {
  const input = { ...preset, values: { temp: 10 }, portrait: { acne: 15 } }
  assert.deepEqual(selectPresetParts(input, ['裁剪比例']), preset)
  assert.deepEqual(selectPresetParts(input, ['基础调色']), { name: preset.name, values: { temp: 10 } })
  assert.equal(scaledPreset(input, 1).cropRatio, ratio)
  assert.equal(scaledPreset(input, 0).cropRatio, undefined)
  assert.equal(stack({ preset: input, strength: 50 }, { preset: input, strength: 40 })?.cropRatio, undefined)
  assert.equal(stack({ preset, strength: 100 }), undefined)
  assert.deepEqual(stack({ preset, strength: 100 }, undefined, ratio), preset)
  const combined = stack(
    { preset: input, strength: 50 },
    { preset: { ...input, cropRatio: 1 }, strength: 40 },
    ratio,
  )!
  assert.equal(combined.cropRatio, ratio)
  assert.equal(combined.values.temp, 5)
  assert.equal(combined.portrait?.acne, 6)
  assert.equal(stack(undefined, { preset: input, strength: 60 })?.cropRatio, undefined)
})

test('跨图横竖方向、参考框、边界和像素取整与手动裁剪工具一致', () => {
  for (const [width, height] of [
    [6000, 4000],
    [901, 1301],
    [1920, 1080],
    [1024, 1024],
  ]) {
    for (const rotation of [0, 1, 2, 3]) {
      for (const [key, value] of [
        ['1:1', 1],
        ['4:5', ratio],
        ['16:9', 16 / 9],
        ['一寸', 25 / 35],
      ] as const) {
        const photo = frame(width, height)
        photo.edit.rotation = rotation
        photo.edit.mirror = rotation % 2 === 1
        const size = sizeOf(photo, false)
        const shape = { w: size.width, h: size.height }
        for (const base of [
          null,
          { x: 0.63, y: 0.17, w: 0.25, h: 0.3 },
          { x: 0.83, y: 0.88, w: 0.17, h: 0.12 },
        ]) {
          photo.edit.crop = base
          const original = structuredClone(photo)
          const edit = applyCropRatio(photo, photo.edit, value, false)
          const crop = edit.crop ?? full
          const desired = ratioFor(chooseAspect(key, shape, base ?? full), shape)
          assert.deepEqual(crop, reshape(base ?? full, desired, shape))
          assert.ok(crop.x >= 0 && crop.y >= 0 && crop.x + crop.w <= 1 && crop.y + crop.h <= 1)
          assert.ok(Math.abs((crop.w * size.width) / (crop.h * size.height) - value) < 1e-10)
          assert.equal(edit.rotation, rotation)
          assert.equal(edit.mirror, photo.edit.mirror)
          assert.equal(applyCropRatio(photo, edit, value, false), edit)
          assert.deepEqual(photo, original)
        }
      }
    }
  }
  const photo = frame()
  const edit = applyCropRatio(photo, photo.edit, ratio, false)
  assert.deepEqual(sizeOf({ ...photo, edit }), { width: 819, height: 1024 })
  assert.equal(captureRatio(1.5, edit.crop), ratio)
})

test('保留手动裁剪，允许再次改预设取景，手工移动后重新保护，未勾选保持原裁剪', () => {
  const target = frame()
  const notes = new Set<string>()
  const initial = applyCropRatio(target, target.edit, 1, true)
  assert.equal(isManual(initial, 'crop'), false)
  const changed = applyCropRatio(target, initial, ratio, true)
  assert.notDeepEqual(changed.crop, initial.crop)
  const manual = markManualChanges(changed, { ...changed, crop: { ...changed.crop!, x: 0.03 } })
  assert.ok(isManual(manual, 'crop'))
  assert.equal(applyCropRatio(target, manual, 1, true, notes), manual)
  assert.ok(notes.has('已保留手动裁剪'))
  assert.equal(applyCropRatio(target, manual, undefined, false), manual)
  assert.equal(syncEdit(initial, manual, [], false).crop, manual.crop)
  const old = frame()
  old.edit.crop = { x: 0.4, y: 0.3, w: 0.25, h: 0.2 }
  const transformed = transform(old, true)
  assert.equal(applyCropRatio(old, transformed, ratio, true), transformed)
  const override = applyCropRatio(old, old.edit, ratio, false)
  assert.ok(Math.abs(override.crop!.x + override.crop!.w / 2 - 0.525) < 1e-10)
  assert.ok(Math.abs(override.crop!.y + override.crop!.h / 2 - 0.4) < 1e-10)
  assert.ok(!isManual(override, 'crop'))
})

test('临时导出按目标原片预估尺寸，保护手调时保持原构图，比例无法容纳一像素时提示并跳过', () => {
  const photo = frame(1200, 900)
  const raw = exportFrame(photo)
  assert.equal(raw.width, 1200)
  const variant = exportFrame(photo, choice)
  assert.equal(variant.width, 720)
  assert.equal(variant.height, 900)
  assert.equal(photo.edit.crop, null)
  assert.deepEqual(variant.edit, applyCropRatio(photo, photo.edit, ratio, true))
  photo.edit.crop = { x: 0.1, y: 0, w: 0.75, h: 1 }
  const original = structuredClone(photo)
  assert.equal(exportFrame(photo, choice).width, 900)
  assert.match(exportFrame(photo, choice).cropNote ?? '', /保留手动裁剪/)
  const allowed = exportFrame(photo, { ...choice, protect: false })
  assert.equal(allowed.width, 720)
  assert.equal(allowed.cropNote, undefined)
  assert.deepEqual(photo, original)
  const tiny = frame(2, 2)
  const out = exportFrame(tiny, { ...choice, preset: { ...preset, cropRatio: 5 } })
  assert.equal(out.edit, tiny.edit)
  assert.match(out.cropNote ?? '', /超出画幅/)
  const onePixel = exportFrame(frame(99, 49), { ...choice, preset: { ...preset, cropRatio: 1 / 49 } })
  assert.equal(onePixel.cropNote, undefined)
  assert.deepEqual([onePixel.width, onePixel.height], [1, 49])
})
