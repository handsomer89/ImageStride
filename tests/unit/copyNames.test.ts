import assert from 'node:assert/strict'
import test from 'node:test'
import { checkCopyName, copyNameContext, splitPhotoName } from '../../src/core/copyNames.ts'
import { cloneName, prepareChange, jumpTo, recordChange, rememberExports } from '../../src/core/photoHistory.ts'
import { blank, type Library, type Photo } from '../../src/core/model.ts'
import { photoInfoRows } from '../../src/features/library/photoInfoRows.ts'
import { markExported } from '../../src/features/export/exportTask.ts'
import { planFiles } from '../../src/features/export/exportPresets.ts'

const source: Photo = {
  id: 'original',
  name: 'Studio.02.NeF',
  edit: blank(),
  width: 1024,
  height: 768,
  favorite: true,
  exported: false,
  raw: true,
  thumb: '',
}
const copy = { ...source, id: 'copy', name: 'Studio.02_副本.NeF', copyOf: source.id }
const sibling = { ...copy, id: 'other', name: '暖灯婚宴精修.NeF' }
const project = { id: 'demo', name: '练习', current: source.id, photos: [source, copy, sibling] }
const library: Library = { projects: [project], active: project.id, presets: [] }
const context = copyNameContext(project.photos, copy)

test('保留源文件扩展名和大小写，已有副本兼容无扩展名和多句点', () => {
  assert.equal(context.source, source.name)
  assert.equal(context.stem, 'Studio.02_副本')
  assert.equal(context.extension, '.NeF')
  assert.deepEqual(splitPhotoName('无扩展名'), { stem: '无扩展名', extension: '' })
  const input = '红幕双人精修 · 1.2'
  assert.equal(checkCopyName(context, input), '')
  assert.equal(checkCopyName(context, '春'.repeat(64)), '')
  const named = { ...copy, sourceName: context.source, name: input + context.extension }
  assert.equal(copyNameContext([named], named).source, source.name)
  assert.ok(checkCopyName(copyNameContext([named], named), 'Studio.02'))
  assert.equal(cloneName(named.name, new Set()), '红幕双人精修 · 1.2_副本.NeF')
  assert.deepEqual(planFiles([named], { kind: 'suffix', text: '_精修' }, 'image/jpeg'), [
    { name: input + '_精修.jpg', numbered: false },
  ])
  const info = photoInfoRows({ ...named, sourceName: 'private/path/' + source.name })
  assert.equal(info.name, named.name)
  assert.deepEqual(
    info.file.find(([k]) => k === '原片名'),
    ['原片名', source.name],
  )
  assert.doesNotMatch(JSON.stringify(info), /private/)
})

test('拒绝路径、伪装扩展名、设备名、空白及规范化后与项目中照片重名的输入', () => {
  for (const invalid of [
    '',
    ' ',
    '\u200b',
    '.',
    '..',
    '../新照',
    'C:\\新照',
    '\\\\share\\x',
    '源\u202eGNP',
    '开头\n',
    'a|b',
    '　红幕',
    '婚宴.',
    '暖灯 ',
    '.隐藏',
    '有：冒号',
    'a/b',
    'a／b',
    'a*b',
    'a?b',
    '灯<光>',
    'COn',
    'CONIN$',
    'ConOut$',
    'aux',
    'prn',
    'NUL.1',
    'nul .2',
    'CLOCK$',
    'lPt¹',
    'COM3',
    'ｃｏｍ２',
    '照相.jpg',
    '影棚.NEF',
    '试片.png.exe',
    '暖灯婚宴精修',
    'STUDIO.02',
    'Ｓtudio.02',
    '晚'.repeat(65),
  ]) {
    assert.ok(checkCopyName(context, invalid), JSON.stringify(invalid))
  }
  const others = copyNameContext([copy, { ...source, name: 'Café.JPG' }], copy)
  assert.ok(checkCopyName(others, 'CAFE\u0301'))
  assert.equal(context.taken(), false)
  const claimed = { ...sibling, name: 'studio.02_副本.JPG' }
  assert.equal(copyNameContext([source, copy, claimed], copy).taken(), true)
})

test('重命名仅作用于副本，不改变编辑、原片、其他副本或已导出状态', () => {
  const rename = (photo: Photo) => ({ ...photo, name: '红幕双人精修.NeF', sourceName: context.source })
  const transaction = prepareChange(project, library, '重命名副本', (photo) =>
    photo === sibling ? photo : rename(photo),
  )!
  assert.equal(transaction.photos[0], source)
  assert.equal(transaction.photos[2], sibling)
  assert.deepEqual(transaction.action.before, [copy])
  assert.deepEqual(transaction.action.after, [rename(copy)])
  assert.equal(transaction.photos[1].edit, copy.edit)
  const saved = markExported(
    { ...library, projects: [{ ...project, photos: transaction.photos }] },
    project.id,
    [copy],
  )
  const histories = new Map()
  recordChange(histories, transaction.action)
  rememberExports(histories, [copy])
  const active = { ...saved.projects[0], current: copy.id }
  assert.equal(jumpTo(histories, saved.projects[0], 0), undefined)
  const undo = jumpTo(histories, active, 0)!
  assert.deepEqual(undo, [source, { ...copy, exported: true }, sibling])
  assert.deepEqual(jumpTo(histories, { ...active, photos: undo }, 1), active.photos)
})
