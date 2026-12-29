import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createExporter } from '../../desktop/exports.cjs'
import { setLanguage, tr } from '../../desktop/locale.cjs'
import { manifest } from '../../desktop/models/manifest.cjs'
import { createModelService } from '../../desktop/models/service.cjs'

test('原生对话框 · 只翻译模板，保留文件名和插值，未知语言回落中文', (t) => {
  t.after(() => setLanguage('zh-CN'))
  const file = '导入照片$&{0}.png'
  const key = '将「{0}」重新关联到当前项目？'
  assert.equal(tr(key, file), '将「' + file + '」重新关联到当前项目？')
  setLanguage('en-US')
  assert.equal(tr(key, file), 'Relink “' + file + '” to the current project?')
  assert.equal(tr('{0} 字节', 1), '1 byte')
  assert.equal(tr('{0} 字节', 1024), '1,024 bytes')
  assert.equal(tr('toString'), 'toString')
  for (const { name } of manifest) assert.doesNotMatch(tr(name), /\p{Script=Han}/u)
  setLanguage('invalid')
  assert.equal(tr('导入照片'), '导入照片')
})

test('原生对话框 · 已建服务每次弹出时取最新语言，取消仍是默认选择', async (t) => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'imagestride-language-'))
  t.after(async () => {
    setLanguage('zh-CN')
    await rm(dir, { recursive: true })
  })
  const prompts: { title: string, buttons: string[], defaultId: number, cancelId: number }[] = []
  const dialog = {
    showOpenDialog: (_owner: unknown, options: typeof prompts[number]) => {
      prompts.push(options)
      return { canceled: true }
    },
    showMessageBox: (_owner: unknown, options: typeof prompts[number]) => {
      prompts.push(options)
      return { response: 0 }
    },
  }
  const app = { getPath: () => dir }
  const win = new EventEmitter()
  const exporter = createExporter({ dialog, window: win })
  const models = createModelService({ app, dialog, win })
  try {
    await exporter.pickExportFolder()
    setLanguage('en-US')
    await exporter.pickExportFolder()
    await models.handlers.modelRemove('denoise')
    setLanguage('zh-CN')
    await models.handlers.modelRemove('denoise')
    assert.deepEqual(prompts.map((p) => p.title), [
      '选择导出文件夹', 'Choose export folder', 'Remove local model', '移除本地模型',
    ])
    assert.deepEqual(prompts[2].buttons, ['Cancel', 'Remove'])
    assert.deepEqual(prompts[3].buttons, ['取消', '移除'])
    for (const prompt of prompts.slice(2)) {
      assert.equal(prompt.defaultId, 0)
      assert.equal(prompt.cancelId, 0)
    }
  } finally {
    models.close()
  }
})
