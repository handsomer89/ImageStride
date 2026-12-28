import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { compileFunction } from 'node:vm'
import ts from 'typescript'
import { blank, type Edit, type Photo } from '../../src/core/model.ts'
import { sameEdit } from '../../src/core/equality.ts'
import { denoiseKey, developDefaults } from '../../src/engine/develop/settings.ts'

// Exercise the real workspace scheduler. Hold each worker reply until after
// a new history selection, without loading a model or an actual camera file.
test('高精度降噪撤回时取消过期任务，超时后同一工作区可重试且不重复解码', async () => {
  let reads = 0, terminated = 0, closed = 0
  const jobs: { edit: Edit; reply: (data: object) => void }[] = []
  const frames: Edit[] = []
  const errors: { message: string; pass?: string }[] = []
  class PreviewWorker {
    onmessage?: (event: { data: object }) => void
    postMessage(data: { edit?: Edit }) {
      const reply = (data: object) => this.onmessage!({ data })
      if (data.edit) jobs.push({ edit: data.edit, reply })
      else reply({})
    }
    terminate() { terminated++ }
  }
  const inputs = {
    default: PreviewWorker, sameEdit, denoiseKey, RecentRaw: class {},
    fullSize: { run: (_: unknown, task: () => unknown) => task() },
    rasters: { retain: () => () => {} },
    sourceKey: () => 'photo',
    withPrecisionBudget: (_: unknown, _signal: unknown, task: (options: object) => unknown) =>
      task({ edge: 2048, draft: 512 }),
    openInput: async () => { reads++; return { source: new Blob() } },
    connectNoise: (edit: Edit) => edit.develop?.neural ? {
      link: {}, failure: '推理超时', close: () => { closed++ },
    } : undefined,
  }
  const source = new URL('../../src/engine/precision/workspace.ts', import.meta.url)
  const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const api = {} as typeof import('../../src/engine/precision/workspace.ts')
  const globals = { window: globalThis, document: { createElement: () => ({ getContext: () => ({ drawImage() {} }) }) } }
  compileFunction(outputText, ['require', 'exports'], { contextExtensions: [globals] })(() => inputs, api)
  const original = blank()
  const neural = { ...blank(), develop: { ...developDefaults, neural: 65 } }
  const history = { take() {}, sample() {} } as unknown as InstanceType<typeof api.WorkspaceHistory>
  const photo = { width: 64, height: 32, edit: original } as Photo
  const workspace = new api.PrecisionWorkspace(photo, history, frame => frames.push(frame.edit),
    (error, pass) => errors.push({ message: (error as Error).message, pass }))
  const bitmap = { width: 64, height: 32, close() {} }
  const success = { original: bitmap, edited: bitmap, backend: { kind: 'cpu' } }
  try {
    workspace.render(neural, false, true)
    await setImmediate()
    workspace.render(original, false, true)
    assert.equal(closed, 1)
    jobs.shift()!.reply({ error: 'AI 降噪失败' })
    await setImmediate()
    assert.deepEqual(errors, [])
    assert.equal(jobs[0].edit.develop, undefined)
    jobs.shift()!.reply(success)
    await setImmediate()
    assert.deepEqual(frames, [original])

    workspace.render(neural, false, true)
    const prior = closed
    const shadows = { ...neural, values: { ...neural.values, shadows: 15 } }
    workspace.render(shadows, false, true)
    assert.equal(closed, prior, '只改阴影不应重启同一降噪')
    jobs.shift()!.reply({ error: 'AI 降噪失败' })
    await setImmediate()
    assert.equal(terminated, 0)
    assert.deepEqual(errors, [{ message: '推理超时', pass: denoiseKey(shadows, true) }])
    assert.equal(jobs.length, 0)
    workspace.render(shadows, false, true)
    jobs.shift()!.reply(success)
    await setImmediate()
    assert.deepEqual(frames, [original, shadows])
    assert.equal(reads, 1)

    workspace.render(neural, false, true)
    workspace.render(original, false, true)
    jobs.shift()!.reply(success)
    await setImmediate()
    assert.deepEqual(frames, [original, shadows], '迟到的 AI 结果不应覆盖新历史')
    jobs.shift()!.reply(success)
    await setImmediate()
    assert.deepEqual(frames, [original, shadows, original])
  } finally {
    workspace.dispose()
  }
  assert.equal(terminated, 1)
})
