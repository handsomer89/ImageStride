'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { tr } = require('../../locale.cjs')
const { asset, helper, verify, install, version } = require('./install.cjs')
const { probe } = require('./session.cjs')

// No CUDA scan on startup. A GPU request or the settings page can discover
// an installed runtime. Only an explicit, native-confirmed action can install.
function createCudaManager({
  profile, root = profile, dialog, win, inspect = probe, download = install, check = verify,
  supported = () => fs.existsSync(helper),
}) {
  const name = 'vision-ort-' + version + '-' + process.platform + '-x64'
  const previous = path.join(profile, name)
  const directory = fs.existsSync(previous) ? previous : path.join(root, 'engines', name)
  const size = Math.ceil((asset?.bytes ?? 0) / 2 ** 20)
  let cards = []
  let state
  let detecting
  let current
  let received = 0
  let stopped = false
  function snapshot() {
    return { state, size, percent: Math.floor(received * 100 / asset.bytes) }
  }
  async function detect() {
    cards = []
    if (!fs.existsSync(directory)) {
      state = 'missing'
      return
    }
    state = 'checking'
    try {
      const library = await check(directory)
      cards = await inspect(library).catch(() => [])
      state = cards.length ? 'ready' : 'dependencies'
    } catch {
      state = 'invalid'
    }
  }
  function discover() {
    if (!asset || stopped) return
    if (!state) detecting = detect().finally(() => { detecting = undefined })
    return detecting
  }
  async function action(kind) {
    if (!asset || stopped || !supported()) return
    if (kind === 'cancel') current?.abort()
    if (current) return snapshot()
    if (!detecting && (kind === 'check' ||
      (kind === 'install' && (state === 'prerequisites' || state === 'failed')))) state = undefined
    await discover()
    if (kind !== 'install' || current || stopped ||
      !['missing', 'invalid', 'failed', 'prerequisites'].includes(state)) return snapshot()
    const previous = state
    const controller = current = new AbortController()
    received = 0
    try {
      state = 'checking'
      if (!(await inspect().catch(() => [])).length) {
        state = 'prerequisites'
      } else if (!stopped && !controller.signal.aborted) {
        const result = await dialog.showMessageBox(win, {
          type: 'question',
          title: tr('常规 AI 加速'),
          message: tr('下载 NVIDIA CUDA 执行器？'),
          detail: tr('从 Microsoft NuGet 下载 ONNX Runtime {0}（约 {1} MiB）。校验通过后供常规 AI 自动或手动选择。需本机安装 NVIDIA 驱动、CUDA 13 与 cuDNN 9。不会上传照片或安装驱动。', version, size),
          buttons: [tr('取消'), tr('下载并校验')],
          defaultId: 0,
          cancelId: 0,
        })
        if (result.response !== 1 || stopped || controller.signal.aborted) {
          state = previous
        } else {
          state = 'downloading'
          // Preserve an invalid directory without executing or deleting it.
          if (fs.existsSync(directory)) {
            if (previous !== 'invalid') throw Error('Runtime changed')
            await fs.promises.rename(directory, directory + '.invalid-' + randomUUID())
          }
          const parent = path.dirname(directory)
          await fs.promises.mkdir(parent, { recursive: true })
          if (path.relative(await fs.promises.realpath(parent), parent)) throw Error('Runtime changed')
          await download(directory, {
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20 * 60 * 1000)]),
            progress: (bytes) => { received = bytes },
          })
          if (!stopped) await detect()
        }
      } else state = previous
    } catch {
      state = controller.signal.aborted ? 'missing' : 'failed'
    } finally {
      current = undefined
    }
    return snapshot()
  }
  return {
    directory, action,
    get busy() { return !!current },
    async adapters() {
      await discover()
      return cards
    },
    close() {
      stopped = true
      current?.abort()
    },
  }
}

module.exports = { createCudaManager }
