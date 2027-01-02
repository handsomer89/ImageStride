import assert from 'node:assert/strict'
import { test } from 'node:test'
import { developDefaults, stripRawSettings, validDevelop } from '../../src/engine/develop/settings.ts'
import { serializePreset, parsePresetFile } from '../../src/core/presetFiles.ts'

test('旧项目与预设只去掉 RAW 解码参数，其他细节保留且再次保存不带旧字段', () => {
  const current = { ...developDefaults, neural: 55, model: 'drunet' as const, texture: 14, amount: 41 }
  const legacy = { ...current, fbdd: 2, profile: { kind: 'portrait', amount: 80 }, recover: true }
  assert.equal(validDevelop(legacy), false)
  const edit = { develop: legacy }
  stripRawSettings(edit)
  assert.deepEqual(edit.develop, current)
  const migrated = edit.develop
  stripRawSettings(edit)
  assert.equal(edit.develop, migrated)
  const preset = { name: '活动跟拍', values: { exposure: 0.5 }, develop: legacy }
  const packet = JSON.parse(serializePreset(preset))
  const expected = { ...preset, develop: current }
  assert.deepEqual(packet.preset, expected)
  packet.preset = preset
  assert.deepEqual(parsePresetFile('preset.islook', JSON.stringify(packet)).preset, expected)
  assert.equal(preset.develop.fbdd, 2)
  for (const bad of [{ amount: 151 }, { model: 'other' }, { source: 'x' }]) {
    const develop = { ...legacy, ...bad }
    assert.throws(() => serializePreset({ ...preset, develop } as typeof preset), /调色细节参数无效/)
  }
})

test('无调整记录与只含旧 RAW 设置的照片均不留下空的调色参数', () => {
  stripRawSettings(undefined)
  const obsolete = { develop: { recover: true, fbdd: 1, profile: {} } }
  stripRawSettings(obsolete)
  assert.deepEqual(obsolete, {})
})
