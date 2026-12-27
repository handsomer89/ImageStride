import assert from 'node:assert/strict'
import test from 'node:test'
import examples from '../../src/assets/presetPreviews.json' with { type: 'json' }
import {
  importedWorkflow,
  readLibrary,
  workflowCode,
  workflowLimit,
  writeLibrary,
} from '../../src/features/generation/workflowLibrary.ts'
import { createPreviewReader } from '../../src/features/generation/workflowPreviews.ts'
import { readWorkflow, saveWorkflow, startWorkflow } from '../../src/engine/generation/workflow.ts'

const workflow = startWorkflow({ mode: 'background' })
const code = 'IS2.W.scene-studio.1'
const preview = { before: examples.before, after: Object.values(examples.after)[0] }

test('六个初始条目导出时对应共享库原版，本机硬件档位不改变口令，编辑指令或参数则隐藏', () => {
  const local = readLibrary(writeLibrary(readLibrary(null)))
  const ids = ['natural-light', 'replace', 'flowers', 'studio', 'extend', 'background']
  for (const [i, item] of local.entries()) {
    const draft = { ...item.workflow, variant: 'turbo4' as const, resolution: 768 as const }
    assert.equal(workflowCode(item, draft), 'IS2.W.' + ids[i] + '.1')
    assert.equal(workflowCode(item, { ...draft, prompt: '场景改成草地。' }), undefined)
    assert.equal(workflowCode(item, { ...draft, negative: '新限制' }), undefined)
    assert.equal(workflowCode(item, { ...draft, blend: 67 }), undefined)
    assert.equal(workflowCode({ workflow: item.workflow }, item.workflow), undefined)
  }
  const imported = importedWorkflow(local, workflow, code, preview)
  assert.equal(workflowCode(imported, imported.workflow), code)
  assert.equal(workflowCode(imported, { ...imported.workflow, prompt: '自定义内容' }), undefined)
  assert.equal(workflowCode(imported, { ...imported.workflow, resolution: 512 }), undefined)
  assert.equal(workflowCode(undefined, workflow), undefined)
})

test('共享库工作流重开按口令取图，文件仍为纯参数版本 1，普通文件没有口令或示例', async () => {
  const shared = importedWorkflow([], workflow, code, preview)
  const personal = importedWorkflow([shared], workflow)
  const saved = writeLibrary([shared, personal])
  assert.doesNotMatch(saved, /data:image|preview/)
  const reopened = readLibrary(saved)
  assert.deepEqual(reopened, [
    { workflow, code },
    { workflow: { ...workflow, name: '影棚布景 (2)' } },
  ])
  const reader = createPreviewReader(async (codes) => new Map(codes.map((key) => [key, preview])))
  const ready = Promise.withResolvers<void>()
  const release = reader.subscribe(reopened[0].code!, ready.resolve)
  await ready.promise
  assert.equal(reader.get(code), preview)
  release()
  await Promise.resolve()
  assert.equal(reader.get(code), undefined)
  const [stored, file] = JSON.parse(saved).items
  assert.equal(stored.file, saveWorkflow(workflow))
  assert.equal(JSON.parse(stored.file).version, 1)
  assert.doesNotMatch(stored.file + file, /data:image|IS2\.|preview/)
  assert.deepEqual(readWorkflow(file), personal.workflow)
  assert.throws(() => writeLibrary([{ workflow: { ...workflow, preview } as typeof workflow }]))
})

test('不接受旧口令、其他类别、外部图片地址和损坏记录，保留仍可读取的工作流', () => {
  const file = saveWorkflow(workflow)
  const external = { before: 'file:///private.jpg', after: 'https://example.invalid/preview.jpg' }
  for (const bad of ['IS1.legacy', 'IS2.P.summer.1', 'IS2.W.scene-studio.0', 'https://example.invalid']) {
    assert.deepEqual(importedWorkflow([], workflow, bad, preview), { workflow })
    assert.equal(writeLibrary([{ workflow, code: bad, preview }]), JSON.stringify({ items: [file] }))
  }
  const items = [null, 1, 'bad file', { file: '{' }, { file, code, preview: external }, file, { starter: '__proto__' }]
  const safe = readLibrary(JSON.stringify({ items }))
  assert.deepEqual(safe, [{ workflow, code }])
  assert.doesNotMatch(writeLibrary(safe), /private\.jpg|https:/)
  assert.deepEqual(readLibrary(writeLibrary([])), [])
  assert.throws(() => writeLibrary(Array(65).fill({ workflow })), /64/)
})

test('64 条工作流清单可同时容纳初始六条、共享库 21 条和 37 条本地记录，不受预览容量影响', () => {
  const initial = readLibrary(null)
  const shared = Array.from({ length: 21 }, (_, i) => ({
    workflow: { ...workflow, name: '共享场景 ' + i },
    code: 'IS2.W.scene-' + i + '.1',
    preview,
  }))
  const local = Array.from({ length: 37 }, (_, i) => ({
    workflow: { ...workflow, name: '本地场景 ' + i, prompt: '光'.repeat(1800), negative: '暗'.repeat(700) },
  }))
  const rows = [...initial, ...shared, ...local]
  assert.equal(rows.length, workflowLimit)
  const encoded = writeLibrary(rows)
  assert.ok(encoded.length * 2 < 300 * 1024)
  assert.doesNotMatch(encoded, /data:image|base64/)
  const stored = readLibrary(encoded)
  assert.equal(stored.length, 64)
  assert.deepEqual(stored.at(-1), local.at(-1))
  assert.equal(stored.filter((row) => row.code).length, shared.length)
  assert.ok(!stored.some((row) => row.preview))
  const deleted = stored.filter((row) => row.code !== shared[0].code)
  assert.equal(readLibrary(writeLibrary(deleted)).length, 63)
})

test('滚动会跳过过期的预览请求，晚到的结果不能覆盖同口令重新载入的图片', async () => {
  const started = Promise.withResolvers<void>()
  const blocked = Promise.withResolvers<void>()
  const latest = Promise.withResolvers<void>()
  const calls: string[][] = []
  const reader = createPreviewReader(async (keys) => {
    calls.push(keys)
    if (calls.length === 1) {
      started.resolve()
      await blocked.promise
    }
    return new Map(keys.map((key) => [key, preview]))
  })
  let obsolete = 0
  const leave = Array.from({ length: workflowLimit }, (_, i) =>
    reader.subscribe('IS2.W.flow-' + i + '.1', () => obsolete++),
  )
  await started.promise
  assert.ok(calls[0].length <= 4)
  leave.forEach((release) => release())
  await Promise.resolve()
  const fresh = { before: preview.after, after: preview.before }
  const stop = reader.subscribe(calls[0][0], () => obsolete++, fresh)
  const end = reader.subscribe(code, latest.resolve)
  blocked.resolve()
  await latest.promise
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1], [code])
  assert.equal(obsolete, 0)
  assert.equal(reader.get(calls[0][0]), fresh)
  assert.equal(reader.get(code), preview)
  stop()
  end()
})

test('卡片、对比图和标题共用预览，最后一处关闭后释放，读取失败不妨碍再次查看', async () => {
  let reads = 0
  const reader = createPreviewReader(async () => {
    if (++reads === 1) throw Error('临时存储不可用')
    return new Map([[code, preview]])
  })
  const release = reader.subscribe(code, () => {})
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(reader.get(code), undefined)
  release()
  await Promise.resolve()
  const ready = Promise.withResolvers<void>()
  const card = reader.subscribe(code, ready.resolve)
  const detail = reader.subscribe(code, () => {})
  await ready.promise
  card()
  detail()
  const title = reader.subscribe(code, () => {})
  await Promise.resolve()
  assert.equal(reader.get(code), preview)
  assert.equal(reads, 2)
  title()
  await Promise.resolve()
  assert.equal(reader.get(code), undefined)
})

test('首次读取本机历史记录时只补缺少的初始条目，保存后严格按当前列表重开', () => {
  const custom = { ...workflow, prompt: '自己保存的影棚' }
  const entries = readLibrary(JSON.stringify([saveWorkflow(custom)]))
  assert.equal(entries.length, 6)
  assert.deepEqual(entries[0], { workflow: custom })
  const retained = entries.slice(0, 2)
  assert.deepEqual(readLibrary(writeLibrary(retained)), retained)
  assert.deepEqual(readLibrary(writeLibrary(retained.slice(1))), retained.slice(1))
})

test('同名导入保留已有工作流，长名称不截断表情字符，改名不改变局部动作', () => {
  const original = { workflow: { ...workflow, name: '光'.repeat(35) + '🌷背景' } }
  const second = importedWorkflow([original], original.workflow)
  const third = importedWorkflow([original, second], original.workflow)
  assert.equal(original.workflow.name.length, 39)
  assert.equal(second.workflow.name, '光'.repeat(35) + ' (2)')
  assert.equal(third.workflow.name, '光'.repeat(35) + ' (3)')
  assert.equal(readLibrary(writeLibrary([original, second, third])).length, 3)
  const { regionTask: _, ...erase } = startWorkflow({ mode: 'fill', regionTask: 'remove' })
  const copy = importedWorkflow([{ workflow: erase }], erase)
  assert.equal(copy.workflow.name, '擦除杂物 (2)')
  assert.equal(copy.workflow.regionTask, 'remove')
  assert.deepEqual(readWorkflow(saveWorkflow(copy.workflow)), copy.workflow)
})
