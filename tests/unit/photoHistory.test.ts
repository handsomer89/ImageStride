import test from 'node:test'
import assert from 'node:assert/strict'
import {
  withCopies,
  historyFor,
  jumpTo,
  recordChange,
  cloneName,
  prepareChange,
  prepareCopies,
  rememberExports,
  type Histories,
} from '../../src/core/photoHistory.ts'
import { markExported } from '../../src/features/export/exportTask.ts'
import { kept, setFavorite } from '../../src/features/library/selection.ts'
import type { Library, Photo, Project } from '../../src/core/model.ts'

test('副本独立起步，撤销副本编辑保留源图、同批副本和后续导入', () => {
  const [a, b, c, aa, bb] = ['a', 'b', 'c', 'aa', 'bb'].map(id => photo(id))
  const enhanced = { ...bb, favorite: true }
  const histories: Histories = new Map()
  const start = withCopies([a, b], [b.id, a.id], [bb, aa])
  assert.deepEqual(start, [a, aa, b, bb])
  assert.equal(jumpTo(histories, { ...project(start), current: bb.id }, -1), undefined)
  recordChange(histories, { title: '收藏', before: [bb], after: [enhanced] })
  const current = { ...project([a, aa, b, enhanced, c]), current: bb.id }
  const rollback = jumpTo(histories, current, 0)!
  assert.deepEqual(rollback, [...start, c])
  assert.deepEqual(jumpTo(histories, { ...current, photos: rollback }, 1), current.photos)
})
test('同名与副本的副本不会积累多层副本后缀', () => {
  const names = new Set(['小雨_副本.jpg'])
  assert.equal(cloneName('小雨.JPG', names), '小雨_副本_2.JPG')
  assert.equal(cloneName('小雨_副本_2.JPG', names), '小雨_副本_3.JPG')
  assert.equal(cloneName('无扩展', names), '无扩展_副本')
})

function photo(id: string, exposure = 0) {
  return {
    id,
    thumb: id,
    edit: { values: { exposure } },
    exported: false,
  } as Photo
}
function project(photos: Photo[]): Project {
  return { id: 'a', name: '本机', photos, current: photos[0]?.id ?? '' }
}
function library(p: Project): Library {
  return { projects: [p], active: p.id, presets: [] }
}

test('交错编辑、撤销、重做和历史跳转仅作用于当前照片，空历史不分配记录', () => {
  const a = photo('a'), b = photo('b'), c = photo('c')
  const first = photo('a', 1), second = photo('b', 2)
  const histories: Histories = new Map()
  recordChange(histories, { title: '曝光 A', before: [a], after: [first] })
  recordChange(histories, { title: '曝光 B', before: [b], after: [second] })
  const live = project([first, second, c])
  assert.equal(historyFor(histories, c).position, 0)
  assert.equal(histories.size, 2)
  assert.equal(jumpTo(histories, { ...live, current: 'c' }, 0), undefined)
  assert.equal(jumpTo(histories, live, -1), undefined)
  assert.equal(jumpTo(histories, live, 2), undefined)
  const undoA = jumpTo(histories, live, 0)!
  assert.deepEqual(undoA, [a, second, c])
  assert.equal(undoA[1], second)
  const undoB = jumpTo(histories, { ...project(undoA), current: 'b' }, 0)!
  assert.deepEqual(undoB, [a, b, c])
  const nextA = photo('a', 3)
  recordChange(histories, { title: '新 A', before: [a], after: [nextA] })
  assert.deepEqual(historyFor(histories, a).steps.map(s => s.title), ['起始状态', '新 A'])
  assert.deepEqual(historyFor(histories, b).steps.map(s => s.title), ['起始状态', '曝光 B'])
  const redoB = jumpTo(histories, { ...project([nextA, b, c]), current: 'b' }, 1)!
  assert.deepEqual(redoB, [nextA, second, c])
})

test('批量同步按各照片的原值独立回退，已在同值的照片保留自己的重做', () => {
  const a = photo('a'), b = photo('b', 1), c = photo('c', 3)
  const histories: Histories = new Map()
  const previous = photo('c', 4)
  recordChange(histories, { title: '曝光', before: [c], after: [previous] })
  const photos = jumpTo(histories, { ...project([a, b, previous]), current: 'c' }, 0)!
  const start = project(photos)
  const synced = prepareChange(start, library(start), '同步', p => photo(p.id, 3))!
  recordChange(histories, synced.action)
  assert.deepEqual(synced.action.before, [a, b])
  const restored = jumpTo(histories, project(synced.photos), 0)!
  assert.deepEqual(restored, [a, photo('b', 3), c])
  assert.equal(historyFor(histories, b).position, 1)
  assert.equal(historyFor(histories, c).position, 0)
  assert.deepEqual(jumpTo(histories, { ...project(restored), current: 'c' }, 1), [a, photo('b', 3), previous])
})

test('每张独立保留最近 60 步，长距离跳转只替换本张，移出不清除其他照片历史', () => {
  const histories: Histories = new Map()
  const b = photo('b', 1)
  recordChange(histories, { title: 'B', before: [photo('b')], after: [b] })
  let a = photo('a')
  for (let i = 1; i <= 70; i++) {
    const next = photo('a', i)
    recordChange(histories, { title: String(i), before: [a], after: [next] })
    a = next
  }
  assert.equal(historyFor(histories, a).steps.length, 61)
  assert.equal(historyFor(histories, a).position, 60)
  const restored = jumpTo(histories, project([a, b]), 0)!
  assert.deepEqual(restored, [photo('a', 10), b])
  assert.deepEqual(jumpTo(histories, project(restored), 54), [photo('a', 64), b])
  histories.delete('a')
  assert.deepEqual(jumpTo(histories, project([b]), 0), [photo('b')])
})

test('批量取消收藏时只记录变更的照片，撤销和重做能还原收藏状态与导出记录', () => {
  const old = { ...photo('1'), favorite: true, exported: true, label: '紫' }
  const other = photo('2')
  const before = project([old, other])
  const after = prepareChange(before, library(before), '取消收藏', (p) => setFavorite(p, false))!
  assert.deepEqual(after.action.before, [old])
  assert.deepEqual(after.photos, [{ ...old, favorite: false }, other])
  assert.equal(kept(after.photos[0]), false)
  const histories: Histories = new Map()
  recordChange(histories, after.action)
  const undo = jumpTo(histories, project(after.photos), 0)!
  assert.deepEqual(undo, before.photos)
  assert.equal(kept(undo[0]), true)
  assert.deepEqual(jumpTo(histories, project(undo), 1), after.photos)
  const current = project(after.photos)
  assert.equal(
    prepareChange(current, library(current), '取消收藏', (p) => setFavorite(p, false)),
    undefined,
  )
})

test('先标记再导出，撤销和重做收藏或色标均保留成片状态', () => {
  for (const change of [{ favorite: true }, { label: '红' }]) {
    const a = photo('1')
    const marked = { ...a, ...change }
    const histories: Histories = new Map()
    recordChange(histories, { title: '标记', before: [a], after: [marked] })
    const live = markExported(library(project([marked])), 'a', [marked])
    rememberExports(histories, [marked])
    const undo = jumpTo(histories, live.projects[0], 0)!
    assert.deepEqual(undo, [{ ...a, exported: true }])
    assert.deepEqual(jumpTo(histories, project(undo), 1), [{ ...marked, exported: true }])
  }
})

test('导出只标记对应修图版本，撤销后收到的导出结果能在重做时恢复', () => {
  const copy = photo('2')
  const edited = photo('2', 0.5)
  const histories: Histories = new Map()
  recordChange(histories, { title: '曝光', before: [copy], after: [edited] })
  const previous = jumpTo(histories, project([edited]), 0)!
  rememberExports(histories, [structuredClone(edited)])
  assert.equal(edited.exported, false)
  const redo = jumpTo(histories, project(previous), 1)!
  assert.deepEqual(redo, [{ ...edited, exported: true }])
  assert.deepEqual(jumpTo(histories, project(redo), 0), [copy])
})

test('后台导出与导入在预设或复制过程完成，已导出和新导入的原有记录都保留', () => {
  const a = photo('1')
  const b = photo('2')
  const c = photo('3')
  const initial = project([a, b])
  const live = markExported(library(project([a, { ...b, favorite: true }, c])), 'a', [a, b])
  const [savedA, savedB] = live.projects[0].photos
  const result = prepareChange(initial, live, '预设', (p) =>
    p.id === a.id ? p : { ...p, edit: photo(p.id, 1).edit },
  )!
  assert.equal(result.photos[0], savedA)
  assert.equal(result.photos[2], c)
  assert.deepEqual(result.photos[1], { ...photo('2', 1), favorite: true })
  assert.deepEqual(result.action.before, [savedB])
  const histories: Histories = new Map()
  recordChange(histories, result.action)
  assert.deepEqual(jumpTo(histories, { ...project(result.photos), current: b.id }, 0), [savedA, savedB, c])
  const copy = photo('4')
  assert.deepEqual(prepareCopies(initial, live, [b.id], [copy]), [savedA, savedB, copy, c])
})

test('跳过移除、重新关联和编辑已变的照片，切换项目后不接受旧任务', () => {
  const initial = project([photo('1'), photo('2'), photo('3'), photo('4')])
  const newer = photo('2', 1)
  const relinked = { ...photo('3'), thumb: '3-new' }
  const live = library(project([newer, relinked, photo('4')]))
  const patch = (p: Photo) => ({ ...p, edit: photo(p.id, -1).edit })
  const result = prepareChange(initial, live, '同步', patch)!
  assert.deepEqual(result.photos, [newer, relinked, photo('4', -1)])
  assert.deepEqual(result.action.after, [photo('4', -1)])
  for (const id of ['1', '2', '3']) {
    assert.equal(prepareCopies(initial, live, [id], [photo('5')]), undefined)
  }
  const switched = { ...live, active: 'b' }
  assert.equal(prepareChange(initial, switched, '同步', patch), undefined)
  assert.equal(prepareCopies(initial, switched, ['4'], [photo('5')]), undefined)
})
