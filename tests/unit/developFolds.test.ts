import assert from 'node:assert/strict'
import test from 'node:test'
import { foldPreferences } from '../../src/features/develop/foldState.ts'

function memory() {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  }
}

test('调色组按项目独立保存，重开恢复 RAW 与 LUT，收起最后一组后清除记录', () => {
  const storage = memory()
  const first = foldPreferences(() => storage)
  assert.deepEqual(first.read('a'), {})
  first.save('a', { 白平衡: true, 光线: true, 'RAW 影调': true, '滤镜 · LUT': true })
  assert.deepEqual(first.read('b'), {})
  first.save('b', { '细节 · 降噪': true })
  // A JPEG has no RAW heading. Its other toggles must preserve that choice.
  first.save('a', { ...first.read('a'), 光线: false, 效果: true })
  const next = foldPreferences(() => storage)
  assert.deepEqual(next.read('a'), { 白平衡: true, 'RAW 影调': true, '滤镜 · LUT': true, 效果: true })
  assert.deepEqual(next.read('b'), { '细节 · 降噪': true })
  next.save('b', { '细节 · 降噪': false })
  assert.deepEqual(next.read('b'), {})
  assert.equal(storage.data.size, 1)
})

test('损坏或未知的记录不会打开无关分组，存储受限时仍在当前会话保留', () => {
  const storage = memory()
  let blocked = false
  const prefs = foldPreferences(() => {
    if (blocked) throw Error('storage unavailable')
    return storage
  })
  prefs.save('project', { 光线: true })
  const key = [...storage.data.keys()][0]
  for (const value of ['{', 'null', '{"光线":true}', '["颜色"]'.padEnd(1024)]) {
    storage.setItem(key, value)
    assert.deepEqual(prefs.read('project'), {})
  }
  storage.setItem(key, '["颜色","颜色",null,"未知组","__proto__"]')
  assert.deepEqual(prefs.read('project'), { 颜色: true })
  blocked = true
  prefs.save('project', { 白平衡: true })
  assert.deepEqual(prefs.read('project'), { 白平衡: true })
  assert.deepEqual(prefs.read('other'), {})
  blocked = false
  prefs.save('project', {})
  assert.deepEqual(prefs.read('project'), {})
  assert.equal(storage.data.size, 0)
})
