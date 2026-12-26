import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  builtins,
  defaultSettings,
  planFiles,
  presetName,
  readExports,
  settingsForExport,
  unavailable,
  type ExportSettings,
  type Naming,
} from '../../src/features/export/exportPresets.ts'

const items = (...names: string[]) => names.map((name) => ({ name }))
const suffix: Naming = { kind: 'suffix', text: '' }
const serial: Naming = { kind: 'base', text: '客片', start: 58, digits: 4 }
const preview: ExportSettings = { ...defaultSettings, size: 'edge', edge: 1920, naming: serial }
const regions = { face: 0, body: 60, background: 100 }
const detail: ExportSettings = { ...preview, size: 'detail', strength: 47, regions }

test('方案与上次导出只保留生效的输出参数，过滤目录、照片与闲置字段', () => {
  const input = {
    ...preview,
    folder: 'D:\\private',
    name: 'IMG_0001.JPG',
    items: [{ id: 'photo' }],
    naming: { ...serial, folder: 'C:\\unused' },
    regions,
    strength: 45,
  }
  const library = readExports(
    JSON.stringify({ last: input, presets: [{ name: '  交付  ', settings: input }] }),
  )
  assert.deepEqual(library, { last: preview, presets: [{ name: '交付', settings: preview }] })
  assert.deepEqual(settingsForExport({ ...detail, regions: { ...regions, unused: 'secret' } }), {
    ...defaultSettings,
    naming: serial,
    size: 'detail',
    strength: 47,
    regions,
  })
  for (const { settings } of builtins) assert.deepEqual(settingsForExport(settings), settings)
  assert.equal(
    settingsForExport({ ...preview, naming: { ...serial, text: 'C:\\成片/test' } })?.naming.text,
    'C__成片_test',
  )
})

test('本机方案损坏时忽略异常条目并保留其余方案', () => {
  for (const raw of [null, '{', '0', '[]', 'null', 'x'.repeat(130000)])
    assert.deepEqual(readExports(raw), { presets: [] })
  const presets = [
    null,
    {},
    { name: 123 },
    { name: 'x', settings: false },
    ...['Wedding', 'Wedding ', 'WEDDING', 'B'].map((name) => ({ name, settings: preview })),
  ]
  const library = readExports(JSON.stringify({ presets, last: { ...preview, quality: Infinity } }))
  assert.equal(library.last, undefined)
  assert.deepEqual(
    library.presets.map((p) => p.name),
    ['Wedding', 'B'],
  )
  for (const reserved of [' ', 'a'.repeat(33), 'a\\b', '导出/选项', builtins[0].name])
    assert.equal(presetName(reserved), '')
})

test('不接受无效尺寸、命名规则、分区强度或伪造格式', () => {
  for (const candidate of [
    { ...preview, size: 'destination' },
    { ...preview, format: 'text/html' },
    { ...preview, edge: 0 },
    { ...preview, edge: 65536 },
    { ...preview, edge: '800' },
    { ...preview, edge: 3.5 },
    { ...preview, quality: 101 },
    { ...preview, quality: 0 },
    { ...preview, naming: { ...serial, kind: 'path' } },
    { ...preview, naming: { ...serial, text: 'a'.repeat(49) } },
    { ...preview, naming: { ...serial, start: 0 } },
    { ...preview, naming: { ...serial, start: 1_000_000 } },
    { ...preview, naming: { ...serial, digits: 7 } },
    { ...detail, strength: 102 },
    { ...detail, regions: { ...regions, face: -1 } },
    { ...detail, regions: null },
  ])
    assert.equal(settingsForExport(candidate), undefined)
  assert.equal(settingsForExport({ ...preview, edge: 65535 })?.edge, 65535)
})

test('不可用的放大或分区方案明确说明原因，普通方案仍可用', () => {
  const none = { capable: false, ready: false, configured: false, zoneReady: false }
  const capable = { ...none, capable: true }
  assert.equal(unavailable(preview, none), '')
  assert.match(unavailable({ ...preview, size: 'saved' }, none), /逐张/)
  assert.match(unavailable(detail, none), /放大/)
  assert.match(unavailable(detail, capable), /模型中心/)
  assert.match(unavailable(detail, { ...capable, ready: true }), /智能选区/)
  assert.equal(unavailable(detail, { ...capable, ready: true, zoneReady: true }), '')
  assert.equal(unavailable({ ...preview, size: 'classic' }, capable), '')
})

test('批量编号支持起始值与最小位数，单张保持名称原样', () => {
  assert.deepEqual(planFiles(items('A.png'), serial, 'image/png'), [{ name: '客片.png', numbered: false }])
  const batch = items('A.png', 'B.png', 'C.png')
  const jpg = planFiles(batch, serial, 'image/jpeg')
  assert.deepEqual(
    jpg.map((f) => f.name),
    ['客片_0058.jpg', '客片_0059.jpg', '客片_0060.jpg'],
  )
  assert.ok(jpg.every((f) => !f.numbered))
  const png = planFiles(batch, { ...serial, text: ' ', start: 99, digits: 2 }, 'image/png')
  assert.deepEqual(
    png.map((f) => f.name),
    ['ImageStride_99.png', 'ImageStride_100.png', 'ImageStride_101.png'],
  )
})

test('同批次按 Windows 名称规则避重，保留预先存在的编号与 NFC 等价名称', () => {
  const batch = items('a.NEF', 'A_2.tif', 'A.png', 'a.jpg', 'e\u0301.PNG', 'é.JPG', 'a_2.RAW')
  const files = planFiles(batch, suffix, 'image/png')
  assert.deepEqual(
    files.map((f) => f.name),
    ['a.png', 'A_2.png', 'A_3.png', 'a_4.png', 'é.png', 'é_2.png', 'a_2_2.png'],
  )
  assert.equal(files.filter((f) => f.numbered).length, 4)
})

test('路径分隔符、设备名、尾点与控制字符无法变成文件路径', () => {
  const batch = items('NUL.jpg', 'Lpt².PNG', 'CONIN$.dng', '.hidden.jpg', 'A.   .TIF', 'a/b:<c>\u0001\\?.jpg')
  const names = planFiles(batch, suffix, 'image/jpeg').map((f) => f.name)
  assert.deepEqual(names.slice(0, 5), ['_NUL.jpg', '_Lpt².jpg', '_CONIN$.jpg', '_.hidden.jpg', 'A.jpg'])
  assert.ok(names.every((name) => !/[\x00-\x1f<>:"/\\|?*]/.test(name)))
})

test('大量长文件名使用相同前缀时保留用户后缀、顺序和完整字符', () => {
  const many = Array(10_000).fill({ name: '🟡'.repeat(100) + '.NEF' })
  const names = planFiles(many, defaultSettings.naming, 'image/jpeg').map((f) => f.name)
  assert.equal(new Set(names).size, many.length)
  assert.ok(names.every((n) => n.length <= 210 && n.startsWith('🟡'.repeat(77) + '_精修')))
  assert.ok(names.at(-1)?.endsWith('_精修_10000.jpg'))
})
