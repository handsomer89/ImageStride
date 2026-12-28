import { test } from 'node:test'
import assert from 'node:assert/strict'
import { captureExport, pendingPhotos, markExported } from '../../src/features/export/exportTask.ts'
import type { Library, Photo } from '../../src/core/model'

const photo = (id: string, exposure = 0): Photo =>
  ({
    id,
    name: id + '.png',
    width: 640,
    height: 480,
    thumb: id,
    exported: false,
    edit: { values: { exposure } },
  }) as Photo
const library = (photos: Photo[]): Library => ({
  active: 'other',
  presets: [],
  projects: [
    { id: 'original', current: 'b', name: '原项目', photos },
    { id: 'other', current: 'a', name: '其他项目', photos: [photo('a')] },
  ],
})

test('任务只捕获原批次的不可变编辑版本，切换照片不改变输入', () => {
  const items = [photo('a'), photo('b')]
  const run = captureExport('original', '原项目', items)
  items.splice(0, 2, photo('a', 1), photo('c'))
  assert.deepEqual(run.photoIds, ['a', 'b'])
  assert.equal(run.photos[0].edit.values.exposure, 0)
  assert.equal(run.photos[1].name, 'b.png')
})

test('后台完成保留新编辑、收藏、选择、当前项目和新导入内容，仅标记匹配版本', () => {
  const [a, b, c] = [photo('a'), photo('b'), photo('c')]
  const currentA = { ...a, favorite: true, edit: structuredClone(a.edit) }
  const currentB = photo('b', 1)
  const active = library([currentA, currentB, photo('new')])
  const result = markExported(active, 'original', [a, b, c])
  assert.equal(result.active, 'other')
  assert.equal(result.projects[0].current, 'b')
  assert.equal(result.projects[1], active.projects[1])
  assert.equal(result.projects[0].photos.length, 3)
  assert.deepEqual(result.projects[0].photos[0], { ...currentA, exported: true })
  assert.equal(result.projects[0].photos[1], currentB)
  assert.equal(result.projects[0].photos[2], active.projects[0].photos[2])
  assert.equal(currentA.exported, false)
  assert.equal(markExported(result, 'original', [a, b, c]), result)
})

test('移除、重新关联或切换透明状态后不为不同原片增加导出角标', () => {
  const a = photo('a')
  for (const next of [
    [],
    [{ ...a, width: 641 }],
    [{ ...a, thumb: 'changed' }],
    [{ ...a, transparent: true }],
    [{ ...a, precisionSource: 'png16' as const }],
  ]) {
    const active = library(next)
    assert.equal(markExported(active, 'original', [a]), active)
    assert.equal(markExported(active, 'removed', [a]), active)
  }
})

test('取消后继续或失败重试只挑未写入项，沿用首次命名的全批顺序', () => {
  const photos = ['a', 'b', 'c', 'd'].map((id) => photo(id))
  const written = new Map([['b', { name: '成片_002_2.png', folder: 'output', width: 640, height: 480 }]])
  const all = pendingPhotos(photos, written, [])
  assert.deepEqual(
    all.map((p) => p.index),
    [0, 2, 3],
  )
  const failed = pendingPhotos(photos, written, ['c', 'b', 'a'])
  assert.deepEqual(
    failed.map((p) => p.index),
    [0, 2],
  )
  assert.equal(failed[1].photo, photos[2])
})
