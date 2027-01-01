import test from 'node:test'
import assert from 'node:assert/strict'
import {
  withCopies,
  replay,
  cloneName,
  prepareChange,
  prepareCopies,
  rememberExports,
  type PhotoChange,
} from '../../src/core/photoHistory.ts'
import { markExported } from '../../src/features/export/exportTask.ts'
import { kept, setFavorite } from '../../src/features/library/selection.ts'
import type { Library, Photo, Project } from '../../src/core/model.ts'

test('虚拟副本与源文件相邻，跨历史跳转后导入的照片仍然存在', () => {
  const [a, b, c, aa, bb] = ['a', 'b', 'c', 'aa', 'bb'].map((id) => ({ id }) as Photo)
  const enhanced = { ...bb, favorite: true }
  const actions: PhotoChange[] = [
    {
      title: '复制',
      copies: { sources: [b.id, a.id], selection: [a.id, b.id] },
      before: [],
      after: [bb, aa],
    },
    { title: '收藏', before: [bb], after: [enhanced] },
  ]
  const start = withCopies([a, b], [b.id, a.id], [bb, aa])
  assert.deepEqual(start, [a, aa, b, bb])
  const rollback = replay([a, aa, b, enhanced, c], actions, 2, 0)
  assert.deepEqual(rollback, { photos: [a, b, c], selection: ['a', 'b'], affected: 2 })
  const redo = replay(rollback.photos, actions, 0, 2)
  assert.deepEqual(redo, { photos: [a, aa, b, enhanced, c], selection: ['bb', 'aa'], affected: 2 })
  assert.deepEqual(replay(redo.photos, actions, 2, 1).photos, [a, aa, b, bb, c])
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

test('跨照片撤销和重做定位实际改动，已选中的照片保留多选范围', () => {
  const a = photo('a'), edited = photo('a', 1), b = photo('b'), c = photo('c')
  const actions = [{ title: '曝光', before: [a], after: [edited] }]
  const undo = replay([edited, b, c], actions, 1, 0, ['b', 'c'])
  assert.deepEqual(undo, { photos: [a, b, c], selection: ['a'], affected: 1 })
  const redo = replay(undo.photos, actions, 0, 1, ['b', 'a', 'c'])
  assert.deepEqual(redo, { photos: [edited, b, c], selection: ['a', 'b', 'c'], affected: 1 })
  const selected = ['a', 'c']
  assert.equal(replay(redo.photos, actions, 1, 0, selected).selection, selected)
})

test('多步跳转以最后回放的操作定位，批量不改选择并按照片去重计数', () => {
  const a = photo('a'), b = photo('b'), c = photo('c')
  const first = photo('a', 1), second = photo('b', 2)
  const both = [photo('a', 3), photo('b', 3)]
  const actions = [
    { title: '曝光', before: [a], after: [first] },
    { title: '曝光', before: [b], after: [second] },
    { title: '同步', before: [first, second], after: both },
  ]
  const selection = ['c', 'a']
  const batch = replay([a, b, c], actions, 0, 3, selection)
  assert.deepEqual(batch, { photos: [...both, c], selection: undefined, affected: 2 })
  const back = replay(batch.photos, actions, 3, 1, selection)
  assert.deepEqual(back, { photos: [first, b, c], selection: ['b'], affected: 2 })
  assert.deepEqual(replay([a, b, c], actions, 0, 2, selection).selection, ['b'])
  assert.equal(replay(batch.photos, actions, 3, 2, selection).selection, undefined)
})

test('批量取消收藏时只记录变更的照片，撤销和重做能还原收藏状态与导出记录', () => {
  const old = { ...photo('1'), favorite: true, exported: true, label: '紫' }
  const other = photo('2')
  const before = project([old, other])
  const after = prepareChange(before, library(before), '取消收藏', (p) => setFavorite(p, false))!
  assert.deepEqual(after.action.before, [old])
  assert.deepEqual(after.photos, [{ ...old, favorite: false }, other])
  assert.equal(kept(after.photos[0]), false)
  const undo = replay(after.photos, [after.action], 1, 0).photos
  assert.deepEqual(undo, before.photos)
  assert.equal(kept(undo[0]), true)
  assert.deepEqual(replay(undo, [after.action], 0, 1).photos, after.photos)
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
    const history = [{ title: '标记', before: [a], after: [marked] }]
    const live = markExported(library(project([marked])), 'a', [marked])
    const undo = replay(live.projects[0].photos, history, 1, 0)
    assert.deepEqual(undo.photos, [{ ...a, exported: true }])
    assert.deepEqual(replay(undo.photos, history, 0, 1).photos, [{ ...marked, exported: true }])
  }
})

test('导出只标记对应修图版本，跨步骤跳转和重做虚拟副本也能恢复', () => {
  const a = photo('1')
  const copy = photo('2')
  const edited = photo('2', 0.5)
  const history: PhotoChange[] = [
    { title: '副本', before: [], after: [copy], copies: { sources: ['1'], selection: ['1'] } },
    { title: '曝光', before: [copy], after: [edited] },
  ]
  const actions = rememberExports(history, [structuredClone(edited)])
  assert.equal(edited.exported, false)
  assert.equal(actions[0].after[0].exported, false)
  assert.equal(actions[1].before[0].exported, false)
  const redo = replay([a], actions, 0, 2)
  assert.deepEqual(redo.photos, [a, { ...edited, exported: true }])
  assert.deepEqual(replay(redo.photos, actions, 2, 1).photos, [a, copy])
  const savedCopy = rememberExports(history, [copy])
  assert.deepEqual(replay([a], savedCopy, 0, 1).photos, [a, { ...copy, exported: true }])
  assert.deepEqual(replay([a], savedCopy, 0, 2).photos, [a, edited])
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
  assert.deepEqual(replay(result.photos, [result.action], 1, 0).photos, [savedA, savedB, c])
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
