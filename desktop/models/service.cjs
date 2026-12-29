const { tr } = require('../locale.cjs')
const path = require('node:path')
const fs = require('node:fs')
const { createCudaManager } = require('../ai/cuda/manager.cjs')
const { createInference } = require('../ai/client.cjs')
const { graphicsAdapters, deviceOrder } = require('../ai/adapters.cjs')
const { definition, manifest, resolveIds } = require('./manifest.cjs')
const { installPreference } = require('./selection.cjs')
const { modelPlan } = require('./recommend.cjs')
const { createModelStore } = require('./store.cjs')
const diagnostics = require('../diagnostics/events.cjs')

function createModelService({ app, dialog, utilityProcess, win, compact, locations }) {
  let closed = false
  const profile = app.getPath('userData')
  const open = (checked) => createModelStore({
    dir: locations?.paths.models ?? path.join(profile, 'models'),
    policy: locations?.policy('models'),
    checked,
    manifest,
    onEvent(event) {
      if (event.state === 'error') diagnostics.record('model.failed', { model: event.id })
      if (!closed && !win.isDestroyed()) win.webContents.send('studio:model-event', event)
    },
  })
  let store = open()
  const cuda = createCudaManager({ profile, root: locations?.layout?.root, dialog, win })
  let reportedCuda
  async function adapters() {
    const [cards, nvidia] = await Promise.all([graphicsAdapters(), cuda.adapters()])
    if (nvidia.length) {
      if (!cards?.length && reportedCuda !== nvidia) {
        reportedCuda = nvidia
        diagnostics.adapters(nvidia)
      }
      return [...nvidia, ...(cards ?? [])]
    }
    return cards ?? (process.platform === 'win32' ? undefined : [])
  }
  const worker = createInference({
    cudaDirectory: cuda.directory,
    utilityProcess,
    profile: locations?.layout?.cache ?? profile,
    version: app.getVersion?.(),
    adapters,
    store: { path: (id) => store.path(id) },
    compact,
    devices: async (preferred) => deviceOrder(await adapters(), preferred),
    progress(event) {
      if (!closed && !win.isDestroyed()) win.webContents.send('studio:detail-progress', event)
    },
  })
  const catalog = manifest.map(({ sources, ...info }) => ({ ...info, sources: sources.map((s) => s.label) }))
  let first = app.isPackaged
  let adaptersRequested = false
  const handlers = {
    modelList: async () => {
      // Start the one-time query alongside the catalog, never block startup.
      if (!adaptersRequested) {
        adaptersRequested = true
        void graphicsAdapters().then((cards) => diagnostics.adapters(cards))
      }
      const states = await store.list()
      const plan = first ? installPreference(process.resourcesPath, profile, require('../../package.json').imageStrideUpdateKind) : undefined
      first = false
      // The marker can suggest a plan, never grant download permission.
      return {
        catalog,
        states,
        plans: [modelPlan('light'), modelPlan('standard')],
        initial: plan?.ids ?? [],
        initialMode: plan?.mode,
      }
    },
    modelInstall: (ids, proxy) => store.install(resolveIds(ids), { allowProxy: proxy === true }),
    modelCancel: (id) => store.cancel(definition(id).id),
    modelRemove: (id) => store.remove(id, async () => {
      const target = definition(id)
      const result = await dialog.showMessageBox(win, {
        type: 'question',
        title: tr('移除本地模型'),
        message: tr('移除「{0}」？', tr(target.name)),
        detail: ['drunet', 'denoise', 'detail', 'quick'].includes(id)
          ? tr('使用此模型的照片将保留参数。再次查看完整效果或导出成片前，需要重新下载或导入对应模型。')
          : tr('已保存的人像定位、修补和蒙版仍可使用。重新计算和处理新照片时需要重新下载或导入该模型。'),
        buttons: [tr('取消'), tr('移除')],
        cancelId: 0,
        defaultId: 0,
      })
      if (result.response !== 1) return false
      worker.stop()
      return true
    }),
    modelImport: async (id) => {
      const model = definition(id)
      const result = await dialog.showOpenDialog(win, {
        title: tr('导入模型 ·') + ' ' + model.file,
        properties: ['openFile'],
        filters: [{ name: tr(model.name), extensions: [path.extname(model.file).slice(1)] }],
      })
      if (!result.canceled && result.filePaths[0]) return store.importFile(id, result.filePaths[0])
    },
    modelImportFolder: async () => {
      const result = await dialog.showOpenDialog(win, {
        title: tr('导入文件夹内的已知模型'),
        buttonLabel: tr('校验并导入'),
        properties: ['openDirectory'],
      })
      const root = result.filePaths[0]
      if (result.canceled || !root) return
      const states = await store.list()
      const summary = { imported: 0, failed: 0, skipped: 0 }
      // Only probe exact, trusted names. Ignore other files and subdirectories.
      for (const { id, file } of manifest) {
        const source = path.join(root, file)
        const info = await fs.promises.lstat(source).catch((error) => {
          if (error.code !== 'ENOENT') summary.failed++
          return null
        })
        if (!info) continue
        if (!info.isFile()) {
          summary.failed++
          continue
        }
        if (!states.some((s) => s.id === id && ['error', 'missing'].includes(s.state))) {
          summary.skipped++
          continue
        }
        try {
          const state = await store.importFile(id, source)
          if (state.state === 'ready') summary.imported++
          else summary.failed++
        } catch {
          summary.failed++
        }
      }
      return summary
    },
    modelAdapters: adapters,
    visionRuntime: cuda.action,
    inference: worker.infer,
    inferenceStop: (requestId) => worker.cancel(requestId),
  }
  let closing
  function close() {
    if (closed) return closing
    closed = true
    cuda.close()
    closing = worker.close()
    store.close()
    return closing
  }
  win.once('closed', close)
  return {
    get store() { return store },
    async reload(checked) {
      const previous = store
      store = open(checked)
      await previous.close()
    },
    handlers, close, releaseIdle: worker.releaseIdle, releaseBeforeGeneration: worker.releaseBeforeGeneration,
    get busy() { return store.busy || cuda.busy || worker.busy },
  }
}
module.exports = { createModelService }
