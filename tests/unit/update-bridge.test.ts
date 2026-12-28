import assert from 'node:assert/strict'
import test from 'node:test'
import { setLanguage } from '../../desktop/locale.cjs'
import { updateBridge } from '../../desktop/update-bridge.cjs'

type Prompt = {
  title: string
  message: string
  detail: string
  buttons: string[]
  defaultId: number
  cancelId: number
}

function setup() {
  const calls: string[] = []
  const prompts: Prompt[] = []
  const state = { phase: 'ready', kind: 'setup', version: '2.0.0', verified: true }
  const controls = {
    busy: false,
    destroyed: false,
    answer: () => 0,
    install: async () => true,
  }
  const win = {
    isDestroyed: () => controls.destroyed,
    setEnabled(enabled: boolean) {
      assert.ok(!controls.destroyed)
      calls.push(enabled ? 'enable' : 'disable')
    },
  }
  const bridge = updateBridge({
    updater: {
      snapshot: () => ({ ...state }),
      install() {
        calls.push('install')
        return controls.install()
      },
    },
    win,
    dialog: {
      showMessageBoxSync(parent: unknown, options: Prompt) {
        assert.equal(parent, win)
        assert.equal(bridge.locked, true)
        prompts.push(options)
        return controls.answer()
      },
    },
    busy: () => controls.busy,
    finish() {
      assert.equal(bridge.locked, true)
      controls.destroyed = true
      calls.push('finish')
    },
  })
  return { bridge, state, controls, calls, prompts, request: bridge.handlers.updateRequestInstall }
}

test('不向渲染进程提供直接安装入口，任务繁忙、未知包类型或下载未完成时拒绝安装', async () => {
  const { bridge, controls, calls, prompts, state, request } = setup()
  assert.equal('install' in bridge.handlers, false)
  controls.answer = () => 1
  controls.busy = true
  assert.equal(await request(), 'busy')
  controls.busy = false
  for (const kind of ['unknown', 'manual', 'appimage', 'dmg']) {
    state.kind = kind
    assert.equal(await request(), 'busy')
  }
  state.kind = 'setup'
  for (const phase of ['idle', 'checking', 'available', 'downloading', 'error', 'installing']) {
    state.phase = phase
    assert.equal(await request(), 'busy')
  }
  assert.equal(bridge.locked, false)
  assert.deepEqual(calls, [])
  assert.deepEqual(prompts, [])
})

test('原生确认框随语言切换，回车和 Esc 默认取消，只有明确选择安装才能继续', async (t) => {
  t.after(() => setLanguage('zh-CN'))
  const { bridge, controls, calls, prompts, request } = setup()
  for (const [locale, cancel, install] of [
    ['zh-CN', '取消', '更新并重启'],
    ['en-US', 'Cancel', 'Update and restart'],
  ]) {
    setLanguage(locale)
    controls.answer = () => 0
    assert.equal(await request(), 'cancel')
    const dialog = prompts.at(-1)!
    assert.equal(dialog.title, 'ImageStride 2.0.0')
    assert.deepEqual(dialog.buttons, [cancel, install])
    assert.equal(dialog.defaultId, 0)
    assert.equal(dialog.cancelId, 0)
    assert.equal(/\p{Script=Han}/u.test(dialog.message + dialog.detail), locale === 'zh-CN')
    controls.answer = () => -1
    assert.equal(await request(), 'cancel')
    assert.equal(bridge.locked, false)
  }
  assert.ok(!calls.includes('disable') && !calls.includes('install') && !calls.includes('finish'))
})

test('确认期间开始的任务阻止安装，复核或启动失败时恢复窗口并允许重试', async () => {
  const { bridge, controls, calls, request } = setup()
  controls.answer = () => {
    controls.busy = true
    return 1
  }
  assert.equal(await request(), 'busy')
  assert.ok(!calls.includes('install'))
  assert.equal(bridge.locked, false)
  controls.answer = () => 1
  controls.busy = false
  calls.length = 0
  controls.install = async () => false
  assert.equal(await request(), 'failed')
  assert.deepEqual(calls, ['disable', 'install', 'enable'])
  assert.equal(bridge.locked, false)
  controls.install = async () => true
  assert.equal(await request(), 'started')
  assert.deepEqual(calls.slice(3), ['disable', 'install', 'finish'])
})

test('从确认到启动完成保持互斥，异步安装成功前不退出，重复请求不再弹窗或执行', async () => {
  const { bridge, controls, calls, prompts, request } = setup()
  const gate = Promise.withResolvers<boolean>()
  controls.answer = () => 1
  controls.install = () => gate.promise
  const first = request()
  assert.equal(bridge.locked, true)
  assert.equal(await request(), 'busy')
  assert.equal(prompts.length, 1)
  assert.deepEqual(calls, ['disable', 'install'])
  gate.resolve(true)
  assert.equal(await first, 'started')
  assert.deepEqual(calls, ['disable', 'install', 'finish'])
  assert.equal(bridge.locked, false)
})

test('免安装版也需明确确认，未验签时两种包均不可执行', async () => {
  const { controls, state, request, calls } = setup()
  controls.answer = () => 1
  state.verified = false
  assert.equal(await request(), 'busy')
  state.kind = 'portable'
  assert.equal(await request(), 'busy')
  state.verified = true
  assert.equal(await request(), 'started')
  assert.deepEqual(calls, ['disable', 'install', 'finish'])
})

test('安装版用受限参数启动已确认的 NSIS 更新，不经命令解释器', async () => {
  const { startWizard } = await import('../../desktop/update-setup.cjs')
  const { EventEmitter } = await import('node:events')
  let detached = false
  const target = 'ImageStride Cache/app.exe'
  await startWizard(target, (file: string, args: string[], options: { shell: boolean }) => {
    assert.equal(file, target)
    assert.deepEqual(args, ['/S', '--updated', '--force-run', '/currentuser'])
    assert.equal(options.shell, false)
    const proc = Object.assign(new EventEmitter(), {
      unref() {
        detached = true
      },
    })
    queueMicrotask(() => proc.emit('spawn'))
    return proc
  })
  assert.ok(detached)
})
