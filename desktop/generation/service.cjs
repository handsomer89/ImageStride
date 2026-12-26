'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { isUint8Array } = require('node:util/types')
const { isPng, sameFile } = require('../exports.cjs')
const { createAssets } = require('./assets.cjs')
const { localPath } = require('./weights/files.cjs')
const { findRuntime } = require('./runtime.cjs')
const { validateRequest } = require('./request.cjs')
const { createWorkerPool } = require('./worker.cjs')
const { detectHardware, planFor } = require('../performance.cjs')
const os = require('node:os')
const profiles = new Set(['auto', 'economy', 'balanced', 'fast'])
const settingActions = new Set([
  'release',
  'runtime',
  'library',
  'int4Folder',
  'detachInt4',
  'disconnect',
  'prefer',
])
let detecting
const { required } = require('./catalog.cjs')
const variantLabels = [
  ['turbo', 'Turbo INT8'],
  ['turbo4', 'Turbo INT4（实验）'],
  ['standard', '标准 INT8'],
]

function removalPrompt({ id, name, file, bytes }, partial, resident) {
  const action = partial ? '清理未完成下载' : '移除本机组件'
  const users = variantLabels.filter(([variant]) => required(variant).includes(id)).map(([, label]) => label)
  const rounded =
    bytes >= 2 ** 30
      ? (bytes / 2 ** 30).toFixed(2) + ' GiB'
      : bytes >= 2 ** 20
        ? (bytes / 2 ** 20).toFixed(1) + ' MiB'
        : ''
  const exact = bytes.toLocaleString('zh-CN') + ' 字节'
  return {
    type: 'warning',
    title: 'ImageStride · 生成模型',
    message: partial ? '清理这份未完成的下载？' : '移除这份本机模型文件？',
    detail: [
      name,
      file,
      '文件大小　' + (rounded ? rounded + '（' + exact + '）' : exact),
      '依赖此组件的方案　' + users.join('、'),
      '',
      '仅永久删除 ImageStride 专用缓存中的上述文件。外部模型库、INT4 文件夹和照片不受影响。',
      partial
        ? '该文件的下载进度将丢失，已安装的组件会保留。'
        : '若没有其他可用副本，相关方案需要重新下载或关联此组件。',
      ...(resident ? ['确认后将先释放驻留的生成引擎。'] : []),
    ].join('\n'),
    buttons: ['取消', action],
    cancelId: 0,
    defaultId: 0,
    noLink: true,
  }
}

async function safeDirectory(base, name) {
  const target = path.join(base, name)
  await fs.mkdir(target, { recursive: true })
  const real = await fs.realpath(target)
  if (path.relative(target, real) || !(await fs.lstat(target)).isDirectory())
    throw Error('本机存储位置已变化，请检查目录。')
  return target
}

// Roll back only the file still owned by this operation. In particular a
// replaced file must survive any later failure in the catalog or preferences.
async function writeNew(filename, data, commit) {
  const out = await fs.open(filename, 'wx', 0o600)
  let created
  try {
    try {
      created = await out.stat({ bigint: true })
      await out.writeFile(data)
      await out.sync()
    } finally {
      await out.close()
    }
    return await commit()
  } catch (error) {
    const partial = await fs.lstat(filename, { bigint: true }).catch(() => undefined)
    if (created && partial?.isFile() && sameFile(created, partial)) await fs.unlink(filename).catch(() => {})
    throw error
  }
}

// A candidate is kept in the editor's memory until its explicit adoption.
// The generated PNG is a new original and does not replace any existing file.
async function adopt(base, bytes, library) {
  if (!isUint8Array(bytes) || bytes.length < 45 || bytes.length > 300 * 1024 * 1024)
    throw Error('生成图像数据无效')
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (!isPng(data) || data.readUInt32BE(16) * data.readUInt32BE(20) > 64000000)
    throw Error('请使用有效的 6400 万像素以内 PNG')
  const folder = await safeDirectory(base, 'generated')
  const filename = path.join(
    folder,
    'ImageStride-' + new Date().toISOString().slice(0, 10) + '-' + randomUUID().slice(0, 12) + '.png',
  )
  return writeNew(filename, data, async () => {
    const [photo] = await library.scan([filename])
    if (!photo) throw Error('无法将生成图加入资料库')
    return photo
  })
}

function createGeneration({
  app,
  win,
  dialog,
  catalog,
  compact,
  runner,
  beforeRun,
  detect = () => (detecting ??= detectHardware()),
}) {
  const base = app.getPath('userData')
  const configuration = path.join(base, 'generation.json')
  const script = app.isPackaged
    ? path.join(process.resourcesPath, 'generation', 'qwen_worker.py')
    : path.join(__dirname, 'qwen_worker.py')
  const pool = createWorkerPool({ notify: publish })
  let settingsTail = Promise.resolve()
  let settingsPending = 0
  let prefs = { variant: 'turbo' },
    hardware,
    assets,
    runtime,
    starting,
    closed = false,
    active,
    lastUpdate = 0
  function send(channel, payload) {
    if (!closed && !win.isDestroyed() && !win.webContents.isDestroyed())
      win.webContents.send('studio:' + channel, payload)
  }
  const performance = () => planFor(hardware, compact ? 'economy' : prefs.performance)
  const state = () => ({
    ...assets.snapshot(),
    runtime: runtime && { root: runtime.root, version: runtime.version },
    variant: prefs.variant,
    compact,
    running: !!active,
    hardware,
    performance: prefs.performance ?? 'auto',
    plan: performance(),
    cache: pool.snapshot(),
  })
  function publish() {
    if (closed || !assets) return
    if (assets.snapshot().busy && Date.now() - lastUpdate < 100) return
    lastUpdate = Date.now()
    send('generation-state', state())
  }
  async function initialize() {
    try {
      const data = JSON.parse(await fs.readFile(configuration, 'utf8'))
      if (data?.variant === 'standard' || data?.variant === 'turbo4') prefs.variant = data.variant
      if (profiles.has(data?.performance)) prefs.performance = data.performance
      if (data?.runtime) prefs.runtime = localPath(data.runtime)
      if (data?.int4Folder) prefs.int4Folder = localPath(data.int4Folder)
      if (data?.external) prefs.external = localPath(data.external)
      if (data?.external === null) prefs.external = null
    } catch {}
    ;[runtime, hardware] = await Promise.all([findRuntime(prefs.runtime), detect()])
    assets = createAssets({
      directory: path.join(base, 'diffusion'),
      external: prefs.external,
      int4Folder: prefs.int4Folder,
      runtimeRoot: () => runtime?.root,
      notify: publish,
    })
    await assets.scan()
  }
  async function ready() {
    if (closed) throw Error('正在退出')
    starting ??= initialize().catch((e) => {
      starting = undefined
      throw e
    })
    await starting
    if (closed) throw Error('正在退出')
  }
  async function save(patch, nextRuntime = runtime) {
    if (closed) throw Error('正在退出')
    const next = { ...prefs, ...patch }
    const temp = configuration + '.' + randomUUID()
    await writeNew(temp, JSON.stringify(next), () => fs.rename(temp, configuration))
    runtime = nextRuntime
    prefs = next
    publish()
  }
  function idle(inSettings = false) {
    if (closed) throw Error('正在退出')
    if (active || assets.snapshot().busy || (!inSettings && settingsPending))
      throw Error('请等待当前生成、模型任务或设置更新结束')
  }
  // Serialize the whole setting change, including worker release and library
  // validation. A later change merges its patch into the last committed prefs.
  function changeSettings(operation) {
    idle(true)
    settingsPending++
    const task = settingsTail
      .then(async () => {
        idle(true)
        await operation()
        return state()
      })
      .finally(() => {
        settingsPending--
      })
    settingsTail = task.catch(() => {})
    return task
  }
  async function configure(profile) {
    await ready()
    if (!profiles.has(profile)) throw Error('请选择可用的资源模式')
    return changeSettings(async () => {
      await pool.release()
      hwAvailable()
      await save({ performance: profile })
    })
  }
  function hwAvailable() {
    // Cached weights are reclaimable. Re-evaluating the tier against our own
    // resident set can evict and reload the model on every other photograph.
    if (hardware && !pool.snapshot().resident)
      hardware = { ...hardware, availableGiB: os.freemem() / 1024 ** 3 }
  }
  async function manage(action, variant, proxy, approved) {
    await ready()
    if (action === 'status') {
      hwAvailable()
      if (!active && !assets.snapshot().busy && !settingsPending) {
        const selected = prefs.runtime
        const next = await findRuntime(selected)
        if (!closed && !active && !assets.snapshot().busy && !settingsPending && prefs.runtime === selected) {
          runtime = next
          await assets.scan()
        }
      }
      return state()
    }
    if (action === 'cancel') {
      if (!active) assets.cancel()
      return state()
    }
    if (settingActions.has(action)) return changeSettings(() => changeModelSetting(action, variant))
    idle()
    if (action === 'remove' || action === 'clearPartial') {
      // Only the fixed component ID travels over the existing IPC channel.
      // All names, sizes, paths and affected variants come from the main process.
      if (proxy !== undefined || approved !== undefined) throw Error('请单独选择一个本机组件')
      const partial = action === 'clearPartial'
      await assets.remove(
        variant,
        partial ? 'partial' : 'file',
        async (target) => {
          if (closed || win.isDestroyed()) return false
          const answer = await dialog.showMessageBox(
            win,
            removalPrompt(target, partial, pool.snapshot().resident),
          )
          return !closed && !win.isDestroyed() && answer?.response === 1
        },
        async () => {
          if (closed || active || pool.snapshot().busy || win.isDestroyed())
            throw Error('当前无法清理本机文件')
          if (pool.snapshot().resident) {
            await pool.release()
            hwAvailable()
          }
        },
      )
    } else {
      required(variant)
      if (!variant) throw Error('请选择模型')
      if (action === 'verify') await assets.verify(variant)
      else if (action === 'download') {
        if (!approved || typeof approved !== 'object' || Array.isArray(approved))
          throw Error('请重新确认需要下载的文件与大小')
        await assets.install(variant, { allowProxy: proxy === true, approved })
      } else throw Error('未知的生成设置操作')
    }
    return state()
  }
  async function changeModelSetting(action, variant) {
    if (action === 'release') {
      await pool.release()
      hwAvailable()
      publish()
    } else if (action === 'runtime' || action === 'library' || action === 'int4Folder') {
      const { filePaths, canceled } = await dialog.showOpenDialog(win, {
        title:
          action === 'runtime'
            ? '选择受信任的 ComfyUI 安装文件夹或便携版根目录'
            : action === 'int4Folder'
              ? '选择已有千问 INT4 扩散模型和编码器的文件夹（只读）'
              : '选择已有的 ComfyUI models 文件夹（只读）',
        properties: ['openDirectory'],
      })
      if (canceled || !filePaths.length) return
      idle(true)
      await pool.release()
      if (action === 'runtime') {
        const next = await findRuntime(filePaths[0])
        if (!next)
          throw Error(
            '未找到支持千问 2.1 的 ComfyUI 与 Python。请选择含 .venv 的 ComfyUI 目录或 NVIDIA 便携版根目录。',
          )
        await save({ runtime: next.root }, next)
        await assets.scan()
      } else if (action === 'int4Folder') {
        await assets.setInt4Folder(filePaths[0], (int4Folder) => save({ int4Folder }))
      } else {
        await assets.setExternal(filePaths[0], (external) => save({ external }))
      }
    } else if (action === 'detachInt4') {
      await pool.release()
      await assets.setInt4Folder(null, (int4Folder) => save({ int4Folder }))
    } else if (action === 'disconnect') {
      await pool.release()
      await assets.setExternal(null, (external) => save({ external }))
    } else if (action === 'prefer') {
      required(variant)
      if (!variant) throw Error('请选择模型')
      if (variant !== prefs.variant) await pool.release()
      await save({ variant })
    }
  }
  async function run(input) {
    const request = validateRequest(input)
    await ready()
    idle()
    if (!runtime) throw Error('请先在「模型与算法 · 生成模型」选择受信任的 ComfyUI 环境。')
    const job = { id: request.id, controller: new AbortController() }
    active = job
    publish()
    const progress = (message) => {
      if (job === active) send('generation-progress', { id: job.id, ...message })
    }
    try {
      progress({ stage: 'checking' })
      const weights = await assets.resolve(request.plan.variant)
      job.controller.signal.throwIfAborted()
      const root = await findRuntime(runtime.root)
      job.controller.signal.throwIfAborted()
      if (!root || root.root !== runtime.root || root.python !== runtime.python)
        throw Error('生成环境已改变，请重新选择安装目录。')
      const folder = await safeDirectory(base, 'generation-temp')
      job.controller.signal.throwIfAborted()
      beforeRun?.()
      hwAvailable()
      const plan = performance()
      const output = await (runner ?? pool.run)({
        ...request,
        cache: plan.cache,
        runtime: root,
        weights,
        script,
        folder,
        signal: job.controller.signal,
        progress,
      })
      job.controller.signal.throwIfAborted()
      return output
    } catch (e) {
      if (job.controller.signal.aborted) {
        // Cancellation can arrive while assets.resolve() is still validating
        // a new request, before the pool receives this job's AbortSignal.
        await pool.release()
        hwAvailable()
        throw Error('已取消本次生成')
      }
      throw e
    } finally {
      active = undefined
      publish()
    }
  }
  function stop(id) {
    if (active && id === active.id) {
      active.controller.abort()
      assets?.cancel()
    }
  }
  return {
    release() {
      if (active) stop(active.id)
      return pool.release()
    },
    handlers: {
      generationModels: manage,
      generationConfigure: configure,
      generationRun: run,
      generationCancel: stop,
      generationAdopt: (bytes) => adopt(base, bytes, catalog),
    },
    close() {
      closed = true
      if (active) stop(active.id)
      return Promise.allSettled([pool.close(), assets?.close()])
    },
  }
}
module.exports = { createGeneration, adopt }
