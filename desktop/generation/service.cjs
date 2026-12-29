'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { language, tr } = require('../locale.cjs')
const { createHash, randomUUID } = require('node:crypto')
const { isUint8Array } = require('node:util/types')
const { isPng, sameFile } = require('../exports.cjs')
const { createAssets } = require('./assets.cjs')
const { absorbs } = require('../models/locations.cjs')
const { localPath, token, inside } = require('./weights/files.cjs')
const { findRuntime } = require('./runtime.cjs')
const { createEngines } = require('./engines.cjs')
const {
  recommended,
  supported,
  unavailable,
  compatibility,
  signature,
  blockReason,
  shared,
} = require('./compatibility.cjs')
const { platformTarget, portableHardware } = require('./portable.cjs')
const { validateRequest } = require('./request.cjs')
const { createWorkerPool, probeRuntime } = require('./worker.cjs')
const { detectHardware, planFor } = require('../performance.cjs')
const os = require('node:os')
const profiles = new Set(['auto', 'economy', 'balanced', 'fast'])
const settingActions = new Set(['release', 'int4Folder', 'detachInt4', 'prefer'])
const engineActions = new Set([
  'installEngine',
  'importEngine',
  'useEngine',
  'probeEngine',
  'removeEngine',
  'clearEngine',
])
let detecting
const { required } = require('./catalog.cjs')
const variantLabels = [
  ['turbo', 'Turbo INT8'],
  ['turbo4', 'Turbo INT4（实验）'],
  ['standard', '标准 INT8'],
]

function removalPrompt({ id, name, file, bytes }, partial, resident) {
  const action = partial ? tr('清理未完成下载') : tr('移除本机组件')
  const users = variantLabels.filter(([variant]) => required(variant).includes(id)).map(([, label]) => tr(label))
  const rounded =
    bytes >= 2 ** 30
      ? (bytes / 2 ** 30).toFixed(2) + ' GiB'
      : bytes >= 2 ** 20
        ? (bytes / 2 ** 20).toFixed(1) + ' MiB'
        : ''
  const exact = tr('{0} 字节', bytes)
  return {
    type: 'warning',
    title: tr('ImageStride · 生成模型'),
    message: partial ? tr('清理这份未完成的下载？') : tr('移除这份本机模型文件？'),
    detail: [
      tr(name),
      file,
      tr('文件大小　{0}', rounded ? tr('{0}（{1}）', rounded, exact) : exact),
      tr('依赖此组件的方案　{0}', users.join(language() === 'en-US' ? ', ' : '、')),
      '',
      tr('仅永久删除 ImageStride 专用缓存中的上述文件。外部模型库、INT4 文件夹和照片不受影响。'),
      partial
        ? tr('该文件的下载进度将丢失，已安装的组件会保留。')
        : tr('若没有其他可用副本，相关方案需要重新下载或关联此组件。'),
      ...(resident ? [tr('确认后将先释放驻留的生成引擎。')] : []),
    ].join('\n'),
    buttons: [tr('取消'), action],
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
      // Some filesystems report creation time from the first completed write.
      if (process.platform === 'win32') created = await out.stat({ bigint: true })
    } finally {
      await out.close()
    }
    return await commit(created)
  } catch (error) {
    const partial = await fs.lstat(filename, { bigint: true }).catch(() => undefined)
    if (created && partial?.isFile() && sameFile(created, partial)) await fs.unlink(filename).catch(() => {})
    throw error
  }
}

// A candidate is kept in the editor's memory until its explicit adoption.
// The generated PNG is a new original and does not replace any existing file.
async function adopt(base, bytes, library, platform = process.platform) {
  if (!isUint8Array(bytes) || bytes.length < 45 || bytes.length > 300 * 1024 * 1024)
    throw Error('生成图像数据无效')
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (!isPng(data) || data.readUInt32BE(16) * data.readUInt32BE(20) > 64000000)
    throw Error('请使用有效的 6400 万像素以内 PNG')
  if (library.adoptGenerated) return library.adoptGenerated(data)
  const folder = await safeDirectory(base, 'generated')
  const filename = path.join(
    folder,
    'ImageStride-' + new Date().toISOString().slice(0, 10) + '-' + randomUUID().slice(0, 12) + '.png',
  )
  return writeNew(filename, data, async (created) => {
    const [photo] = await library.scan([filename])
    if (!photo) throw Error('无法将生成图加入资料库')
    // Only a receipt created alongside this exact Windows output can make
    // it eligible for removal after explicit project deletion. Failure to
    // record it must never fail adoption or remove the image.
    if (platform === 'win32') {
      try {
        const records = await safeDirectory(base, 'generated-receipts')
        const info = await fs.lstat(filename, { bigint: true })
        if (info.isFile() && info.nlink === 1n && sameFile(info, created)) {
          const record = { id: photo.id, stamp: token(info), sha256: createHash('sha256').update(data).digest('hex') }
          await fs.writeFile(path.join(records, path.basename(filename) + '.json'),
            JSON.stringify(record), { flag: 'wx', mode: 0o600 })
        }
      } catch {} // Without proof of ownership the original stays in place.
    }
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
  locations,
  probe = probeRuntime,
  targetPlatform = platformTarget(),
  detect = () => (detecting ??= detectHardware()),
}) {
  const base = app.getPath('userData')
  const { root = base, cache = base } = locations?.layout ?? {}
  const managed = [root, base].map(dir => path.join(dir, 'engines'))
  function weightFolder(dir) {
    const folder = localPath(dir)
    if (managed.some(dir => inside(dir, folder)))
      throw Error('请将模型权重存放在专用引擎目录之外。')
    return folder
  }
  const configuration = path.join(base, 'generation.json')
  const script = app.isPackaged
    ? path.join(process.resourcesPath, 'generation', 'qwen_worker.py')
    : path.join(__dirname, 'qwen_worker.py')
  const pool = createWorkerPool({ notify: publish })
  const packs = targetPlatform.rows
  const engines = createEngines({
    rows: packs,
    base: root, previous: base,
    resources: app.isPackaged ? path.dirname(script) : undefined,
    notify: publish,
  })
  let initialChecks
  let settingsTail = Promise.resolve()
  let settingsPending = 0
  let prefs = { variant: 'turbo' },
    hardware,
    assets,
    starting,
    closed = false,
    active,
    lastUpdate = 0
  function send(channel, payload) {
    if (!closed && !win.isDestroyed() && !win.webContents.isDestroyed())
      win.webContents.send('studio:' + channel, payload)
  }
  const device = () => prefs.device ?? recommended(hardware, packs)
  const selected = () => engines.resolve(device(), prefs.edition)
  const support = (target = device()) =>
    compatibility(hardware, target, engines.resolve(target, prefs.edition), prefs.checks?.[target])
  function selectedHardware() {
    const target = device()
    const cpu = target === 'cpu'
    // DXGI and the inference library can disagree about device ordering.
    const adapter = hardware?.adapters?.filter((item) => item.vendor === target).at(-1)
    const vramGiB = cpu
      ? 0
      : (adapter?.vramGiB ?? (!hardware?.vendor || hardware.vendor === target ? hardware?.vramGiB : 0))
    const gpu = cpu ? undefined : (adapter?.gpu ?? (hardware?.vendor === target ? hardware?.gpu : undefined))
    return { ...hardware, gpu, vramGiB, vendor: cpu ? undefined : target }
  }
  function performance() {
    const cpu = device() === 'cpu'
    const low = compact || cpu || support().integrated
    const plan = planFor(selectedHardware(), low ? 'economy' : prefs.performance)
    if (cpu) plan.reason = 'CPU 计算较慢，使用较小尺寸，完成后释放模型。'
    return plan
  }
  function state() {
    const weights = assets.snapshot()
    const runtime = selected()
    const engine = engines.snapshot(device(), prefs.edition)
    for (const item of engine.options) Object.assign(item, support(item.device))
    return {
      ...weights,
      busy: weights.busy || engines.busy,
      canCancel: weights.canCancel || engines.canCancel,
      engine,
      runtime: runtime && {
        root: runtime.root,
        version: runtime.version,
        edition: runtime.edition,
        device: runtime.device,
      },
      variant: prefs.variant,
      compact,
      running: !!active,
      hardware: selectedHardware(),
      performance: prefs.performance ?? 'auto',
      plan: performance(),
      cache: pool.snapshot(),
    }
  }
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
      // Older runtime paths must never select a Python interpreter. Only
      // persist a device enum and explicitly chosen, read-only weight folders.
      if (supported(data?.device, packs)) prefs.device = data.device
      if (packs.some((pack) => pack.id === data?.edition)) prefs.edition = data.edition
      if (data?.checks && typeof data.checks === 'object') prefs.checks = data.checks
      if (!data?.runtime && data?.int4Folder) prefs.int4Folder = weightFolder(data.int4Folder)
    } catch {}
    const [detected] = await Promise.all([detect(), engines.scan()])
    hardware = await portableHardware(targetPlatform, detected)
    await reload(initialChecks)
    initialChecks = undefined
  }
  async function reload(checked) {
    await assets?.close()
    const directory = locations?.paths.diffusion ?? path.join(base, 'diffusion')
    const policy = locations?.policy('diffusion')
    const merged = policy?.custom && absorbs(directory, prefs.int4Folder)
    assets = createAssets({
      directory,
      policy,
      checked,
      fallback: locations?.fallback,
      int4Folder: merged ? null : prefs.int4Folder,
      notify: publish,
    })
    await assets.scan()
    if (merged) {
      prefs.int4Folder = null
      // The location has committed. A later settings write can retry.
      await save({}).catch(() => {})
    }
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
  async function save(patch) {
    if (closed) throw Error('正在退出')
    const next = { ...prefs, ...patch }
    const temp = configuration + '.' + randomUUID()
    await writeNew(temp, JSON.stringify(next), () => fs.rename(temp, configuration))
    prefs = next
    publish()
  }
  function idle(inSettings = false) {
    if (closed) throw Error('正在退出')
    if (active || assets.snapshot().busy || engines.busy || (!inSettings && settingsPending))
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
      if (!active && !assets.snapshot().busy && !engines.busy && !settingsPending)
        await Promise.all([engines.scan(), assets.scan()])
      return state()
    }
    if (action === 'cancel') {
      if (!active) {
        engines.cancel()
        assets.cancel()
      }
      return state()
    }
    if (engineActions.has(action)) return changeSettings(() => changeEngine(action, variant, proxy, approved))
    if (action === 'runtime') throw Error('请选择 ImageStride 专用生成引擎。')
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
    } else if (action === 'verify' || action === 'download') {
      required(variant)
      if (!variant) throw Error('请选择模型')
      if (action === 'verify') await assets.verify(variant)
      else {
        if (!approved || typeof approved !== 'object' || Array.isArray(approved))
          throw Error('请重新确认需要下载的文件与大小')
        const reason = blockReason(support(), variant)
        if (reason) throw Error(reason)
        await assets.install(variant, { allowProxy: proxy === true, approved })
      }
    } else throw Error('未知的生成设置操作')
    return state()
  }
  async function changeEngine(action, target, proxy, approved) {
    if (!supported(target, packs)) throw Error('请选择有效的生成设备。')
    if (action !== 'installEngine' && (proxy !== undefined || approved !== undefined))
      throw Error('请选择单个生成引擎。')
    await engines.scan()
    idle(true)
    const release = async () => {
      await pool.release()
      hwAvailable()
    }
    if (action === 'removeEngine' || action === 'clearEngine') {
      const archive = action === 'clearEngine'
      await engines.remove(
        target,
        prefs.edition,
        archive,
        async (pack, folder) => {
          if (closed || win.isDestroyed()) return false
          const result = await dialog.showMessageBox(win, {
            type: 'warning',
            title: tr('ImageStride · 生成引擎'),
            message: archive ? tr('清理此引擎的下载缓存？') : tr('移除此专用引擎及其目录？'),
            detail: [
              pack.name + ' · ' + pack.version,
              archive ? pack.file : folder,
              archive
                ? tr('将丢失这份下载的进度。已安装的引擎会保留。')
                : tr('将永久删除上述专用目录内的文件。使用此引擎的设备需要重新安装才能继续生成。'),
              tr('模型权重、外部资料和照片均会保留。'),
            ].join('\n'),
            buttons: [tr('取消'), archive ? tr('清理下载') : tr('移除引擎')],
            cancelId: 0,
            defaultId: 0,
            noLink: true,
          })
          return !closed && !win.isDestroyed() && result.response === 1
        },
        release,
      )
      return
    }
    const blocked = unavailable(hardware, target)
    if (blocked) throw Error(blocked)
    let next
    if (action === 'useEngine' || action === 'probeEngine') {
      next = engines.resolve(target, prefs.edition)
      if (!next) throw Error('请先安装对应的生成引擎。')
    } else {
      let source
      if (action === 'importEngine') {
        const { filePaths, canceled } = await dialog.showOpenDialog(win, {
          title: tr('导入所选设备的官方离线引擎包'),
          ...(packs[0].parts
            ? { properties: ['openDirectory'] }
            : { properties: ['openFile'], filters: [{ name: tr('已支持的官方生成引擎'), extensions: ['7z'] }] }),
        })
        if (canceled || !filePaths.length) return
        idle(true)
        source = localPath(filePaths[0])
      }
      next = await engines.install(target, prefs.edition, { source, approved, proxy })
      if (!next) return
    }
    await release()
    const prior = support(target)
    const checks = { ...prefs.checks }
    const key = signature(hardware, next)
    if (action !== 'useEngine' || !prior.checked || prior.disabled) {
      const result = await engines.probe(target, next.edition, async (signal) => {
        const folder = await safeDirectory(cache, 'generation-temp')
        return probe({ runtime: { ...next, integrated: shared(hardware, target) }, script, folder, signal })
      })
      if (!result) return
      checks[target] = { ...result, signature: key }
    }
    const current = compatibility(hardware, target, next, checks[target])
    if (current.disabled || (action === 'probeEngine' && device() !== target)) {
      await save({ checks })
      return
    }
    // When one quantization fails its local operator check, offer the
    // supported one. A weight download still needs its own exact byte quote.
    const variant = blockReason(current, prefs.variant) ? (current.int8 ? 'turbo' : 'turbo4') : prefs.variant
    await save({ device: target, edition: next.edition, checks, variant })
  }
  async function reinstall(edition) {
    await ready()
    return changeSettings(async () => {
      const target = device() === 'cpu' ? 'cpu' : edition
      const blocked = unavailable(hardware, target)
      if (blocked) throw Error(blocked)
      await engines.reinstall(target, edition, async (pack, folder, bytes, repair) => {
        const answer = await dialog.showMessageBox(win, {
          type: 'question', title: tr('存储管理'),
          message: tr('重装生成引擎并在验证后清理旧引擎？'),
          detail: [pack.name, folder, repair && tr('将先清理新位置中已确认的损坏引擎文件。'),
            tr('仅下载引擎 · {0} MiB', Math.ceil(bytes / 2 ** 20))].filter(Boolean).join('\n'),
          buttons: [tr('取消'), tr('重新安装')], defaultId: 0, cancelId: 0, noLink: true,
        })
        if (answer.response !== 1 || closed) return false
        await pool.release()
        return true
      }, async (runtime, signal) => {
        const folder = await safeDirectory(cache, 'generation-temp')
        const result = await probe({ runtime: { ...runtime, integrated: shared(hardware, target) }, script, folder, signal })
        signal.throwIfAborted()
        const check = { ...result, signature: signature(hardware, runtime) }
        const status = compatibility(hardware, target, runtime, check)
        if (status.disabled || !status.checked) throw Error(status.reason || '生成引擎验证失败，已保留旧引擎。')
        if (selected()?.edition === edition) await save({ checks: { ...prefs.checks, [target]: check } })
        return true
      })
    })
  }
  async function changeModelSetting(action, variant) {
    if (action === 'release') {
      await pool.release()
      hwAvailable()
      publish()
    } else if (action === 'int4Folder') {
      const { filePaths, canceled } = await dialog.showOpenDialog(win, {
        title: tr('选择已有千问 INT4 扩散模型和编码器的文件夹（只读）'),
        properties: ['openDirectory'],
      })
      if (canceled || !filePaths.length) return
      idle(true)
      const folder = weightFolder(filePaths[0])
      locations?.checkLibrary(folder)
      await pool.release()
      await assets.setInt4Folder(folder, (int4Folder) => save({ int4Folder }))
    } else if (action === 'detachInt4') {
      await pool.release()
      await assets.setInt4Folder(null, (int4Folder) => save({ int4Folder }))
    } else if (action === 'prefer') {
      required(variant)
      if (!variant) throw Error('请选择模型')
      const reason = selected() && blockReason(support(), variant)
      if (reason) throw Error(reason)
      if (variant !== prefs.variant) await pool.release()
      await save({ variant })
    }
  }
  async function run(input) {
    const request = validateRequest(input)
    await ready()
    idle()
    const runtime = selected()
    if (!runtime) throw Error('请先在「模型与算法 · 生成模型」安装生成引擎。')
    const capabilities = support()
    const reason = blockReason(capabilities, request.plan.variant)
    if (reason) throw Error(reason)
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
      const root = await findRuntime(
        path.dirname(path.dirname(runtime.root)),
        packs.find((p) => p.id === runtime.edition),
      )
      job.controller.signal.throwIfAborted()
      if (!root || root.root !== runtime.root || root.python !== runtime.python || root.seal !== runtime.seal)
        throw Error('生成环境已改变，请在生成模型设置中重新检查引擎。')
      const folder = await safeDirectory(cache, 'generation-temp')
      job.controller.signal.throwIfAborted()
      await beforeRun?.()
      job.controller.signal.throwIfAborted()
      hwAvailable()
      const plan = performance()
      const output = await (runner ?? pool.run)({
        ...request,
        cache: plan.cache,
        runtime: { ...root, device: runtime.device, integrated: capabilities.integrated },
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
    get busy() {
      return !!(active || assets?.snapshot().busy || engines.busy || settingsPending || pool.snapshot().busy)
    },
    previousEngines: engines.previous,
    reinstall,
    async reload(checked) {
      if (assets) {
        await reload(checked)
        publish()
      } else {
        // Preserve validated identities until the first generation panel opens.
        initialChecks = checked
      }
    },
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
      return Promise.allSettled([pool.close(), assets?.close(), engines.close(), settingsTail])
    },
  }
}
module.exports = { createGeneration, adopt }
