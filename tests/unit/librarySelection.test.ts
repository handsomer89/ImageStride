import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blank, type Photo } from '../../src/core/model.ts'
import {
  displayOrder,
  galleryStep,
  markFromKey,
  parseView,
  planMark,
  readBadges,
  selectedCopies,
  defaults,
} from '../../src/features/library/selection.ts'
import { checkPresetName } from '../../src/features/presets/save.ts'

function photo(name: string, stars = 0): Photo {
  return {
    id: name,
    name,
    stars,
    flag: false,
    edit: blank(),
    width: 1,
    height: 1,
    exported: false,
    thumb: '',
  } as Photo
}
const a = photo('IMG_1', 1)
const b = photo('IMG_2')
const c = photo('IMG_10', 3)
const gallery = [a, b, c]
const selected = new Set(gallery.map((p) => p.id))
const marked = displayOrder(gallery, { filter: '有星级', sort: '文件名降序' })
const key = (key: string, code = '', shiftKey = false) => ({
  key,
  code,
  shiftKey,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
})

test('筛选、自然文件名排序、标记前顺序快照与最后一张停留', () => {
  assert.deepEqual(marked, [c, a])
  assert.deepEqual(gallery, [a, b, c])
  const plan = planMark(marked, selected, c.id, { stars: 0 }, false, true, false)!
  assert.equal(plan.next, a.id)
  assert.deepEqual(plan.ids, [c.id])
  const after = marked.map((p) => (plan.ids.includes(p.id) ? { ...p, ...plan.changes } : p))
  assert.deepEqual(displayOrder(after, { filter: '有星级', sort: '文件名降序' }), [a])
  assert.equal(planMark(marked, selected, a.id, { stars: 5 }, false, true, false)?.next, undefined)
  assert.equal(planMark(marked, selected, b.id, { flag: true }, false, true, false), undefined)
  assert.deepEqual(displayOrder(gallery, { filter: '未评分', sort: '导入顺序' }), [b])
  assert.deepEqual(displayOrder(gallery, { filter: '未标记', sort: '导入顺序' }), [b])
})

test('自动跳片和 Shift 只影响本次单张标记，批量只包含可见且已选的照片', () => {
  for (const auto of [true, false])
    for (const shift of [true, false]) {
      const plan = planMark(marked, selected, c.id, { stars: 5 }, false, auto, shift)!
      assert.equal(plan.next, auto !== shift ? a.id : undefined)
      const bulk = planMark(marked, selected, c.id, { label: '蓝' }, true, auto, shift)!
      assert.deepEqual(bulk.ids, [c.id, a.id])
      assert.equal(bulk.next, undefined)
      assert.equal(bulk.title, '设置色标 · 2 张')
    }
  const unrelated = planMark(gallery, new Set([a.id, b.id]), c.id, { flag: true }, true, false, false)!
  assert.deepEqual(unrelated.ids, [c.id])
  const mixed = [{ ...a, flag: true }, b]
  assert.deepEqual(planMark(mixed, selected, a.id, { flag: false }, true, false, false)?.changes, {
    flag: true,
    rejected: false,
  })
  assert.deepEqual(
    planMark(
      mixed.map((p) => ({ ...p, flag: true })),
      selected,
      a.id,
      { flag: false },
      true,
      false,
      false,
    )?.changes,
    { flag: false, rejected: false },
  )
})

test('留用、排除、无旗标互斥，兼容缺少 rejected 的旧项目和旧筛选名称', () => {
  const keep = { ...a, flag: true }
  const rejected = { ...b, rejected: true }
  const rows = [keep, rejected, c]
  const show = (filter: string) => displayOrder(rows, { filter, sort: '导入顺序' })
  assert.deepEqual(show('留用旗标'), [keep])
  assert.deepEqual(show('排除旗标'), [rejected])
  assert.deepEqual(show('未标旗'), [c])
  assert.deepEqual(show('未标记'), [])
  assert.deepEqual(show('隐藏已排除'), [keep, c])
  assert.equal(parseView('{"filter":"已标旗"}').filter, '留用旗标')
  const run = (k: string, anchor: Photo, all = false) =>
    planMark(rows, selected, anchor.id, markFromKey(key(k), anchor)!, all, true, false)!
  assert.deepEqual(run('p', rejected).changes, { flag: true, rejected: false })
  assert.deepEqual(run('x', keep).changes, { flag: false, rejected: true })
  assert.deepEqual(run('x', rejected).changes, { flag: false, rejected: false })
  assert.deepEqual(run('X', rejected, true).changes, { flag: false, rejected: true })
  assert.deepEqual(run('u', keep, true).changes, { flag: false, rejected: false })
  assert.equal(run('X', keep).next, rejected.id)
  assert.equal(run('X', keep, true).next, undefined)
  for (const k of ['x', 'u']) assert.equal(markFromKey({ ...key(k), ctrlKey: true }, keep), undefined)
  assert.deepEqual(run('8', rejected).changes, { label: '绿' })
  assert.deepEqual(run('0', rejected).changes, { stars: 0 })
  assert.equal('rejected' in keep, false)
})

test('批量虚拟副本按可见序列排除隐藏项，右击未选照片不触发批量操作', () => {
  assert.deepEqual(selectedCopies(marked, selected), [c.id, a.id])
  assert.deepEqual(selectedCopies(marked, selected, c.id), [c.id, a.id])
  assert.deepEqual(selectedCopies(marked, selected, b.id), [])
  assert.deepEqual(selectedCopies(gallery, new Set([a.id, c.id]), b.id), [])
  assert.deepEqual(selectedCopies(marked, new Set([c.id, b.id])), [])
})

test('缩略图显示选项只读取已知布尔值，不会隐藏坏数据未指定的状态', () => {
  const all = { raw: true, edited: true, exported: true, copy: true }
  assert.deepEqual(readBadges(null), all)
  assert.deepEqual(readBadges('{"raw":false,"edited":"false","other":true}'), { ...all, raw: false })
  assert.deepEqual(readBadges('{"edited":false,"exported":false,"copy":false}'), {
    ...all,
    edited: false,
    exported: false,
    copy: false,
  })
  assert.deepEqual(readBadges('{bad'), all)
  assert.deepEqual(readBadges('x'.repeat(1024)), all)
})

test('0–9 主键区、小键盘与 Shift 符号兼容，不把系统组合键解释成选片命令', () => {
  for (let n = 0; n <= 9; n++) {
    const expected = n <= 5 ? { stars: n } : { label: ['红', '黄', '绿', '蓝'][n - 6] }
    for (const stroke of [
      key(String(n)),
      key(')!@#$%^&*('[n], 'Digit' + n, true),
      key(String(n), 'Numpad' + n),
    ]) {
      assert.deepEqual(markFromKey(stroke, b), expected)
      for (const modifier of ['ctrlKey', 'altKey', 'metaKey']) {
        assert.equal(markFromKey({ ...stroke, [modifier]: true }, b), undefined)
      }
    }
  }
  assert.deepEqual(markFromKey(key('P'), b), { flag: true })
  assert.deepEqual(markFromKey(key('p'), { ...b, flag: true }), { flag: false })
  assert.equal(markFromKey(key('ArrowRight'), a), undefined)
  assert.equal(markFromKey(key('Home', 'Numpad7'), a), undefined)
  assert.deepEqual(markFromKey(key('Home', 'Numpad7', true), a), { label: '黄' })
  assert.equal(markFromKey(key('!'), a), undefined)
})

test('每项目的筛选与排序只接受当前有效的选项，损坏记录回到安全默认', () => {
  assert.deepEqual(parseView(null), defaults)
  assert.deepEqual(parseView('{bad'), defaults)
  assert.deepEqual(parseView('{"filter":"__proto__","sort":"constructor"}'), defaults)
  assert.deepEqual(parseView('{"filter":"未导出","sort":"星级从低到高","scope":"all"}'), {
    filter: '未导出',
    sort: '星级从低到高',
  })
  assert.deepEqual(parseView('{"filter":true,"sort":"文件名升序"}'), {
    filter: '全部照片',
    sort: '文件名升序',
  })
})

test('图库按当前列宽上下移动，支持首尾和末行不足一行', () => {
  assert.equal(galleryStep('ArrowDown', 13, 2, 5), 7)
  assert.equal(galleryStep('ArrowUp', 13, 7, 5), 2)
  assert.equal(galleryStep('Home', 13, 8, 5), 0)
  assert.equal(galleryStep('End', 13, 8, 5), 12)
  assert.equal(galleryStep('ArrowDown', 13, 8, 5), 12)
  assert.equal(galleryStep('End', 0, 0, 5), undefined)
})

test('预设名称预告实际新名，不覆盖同名及大小写等价项，拒绝无法分享的名称', () => {
  const saved = ['婚礼', '婚礼 (2)', 'RGB'].map((name) => ({ name, values: { shadows: 12 } }))
  assert.equal(checkPresetName('  婚礼  ', saved).name, '婚礼 (3)')
  assert.match(checkPresetName('婚礼', saved).notice!, /婚礼 \(3\)/)
  assert.equal(checkPresetName('rgb', saved).name, 'rgb (2)')
  assert.equal(checkPresetName('🌷春日').name, '🌷春日')
  assert.equal(checkPresetName('').name, '')
  for (const invalid of ['项目/预设', 'www.example.com', '名称\ud83d', 'x'.repeat(21), '\u202e照片', '   ']) {
    const result = checkPresetName(invalid, saved)
    assert.equal(result.name, '')
    assert.ok(result.error)
  }
  assert.deepEqual(
    saved.map((p) => p.name),
    ['婚礼', '婚礼 (2)', 'RGB'],
  )
})
