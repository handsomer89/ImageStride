const {
  app,
  protocol,
  session,
  dialog,
  ipcMain,
  BrowserWindow,
  screen,
  Menu,
  shell,
  utilityProcess,
} = require('electron')
const path = require('node:path')
const diagnostics = require('./diagnostics/events.cjs')
const { diagnosticsBridge, rendererEvent } = require('./diagnostics/bridge.cjs')
const { createUpdater } = require('./updates.cjs')
const { updateBridge } = require('./update-bridge.cjs')
const { setLanguage, tr } = require('./locale.cjs')
const fs = require('node:fs')
const os = require('node:os')
const { previewMemory } = require('./performance.cjs')
const { openWorkspace } = require('./projects/workspace.cjs')
const { projectBridge } = require('./projects/bridge.cjs')
let projectFiles
const { thumbnailBase } = require('./thumbnail-url.mjs')
const { createExporter } = require('./exports.cjs')
const raw = require('./raw.cjs')
const { readPrecisionRaw, frameResponse, linearRevision } = require('./raw/linear.cjs')
const { createRawCache } = require('./raw/startup-cache.cjs')
const { storageLayout } = require('./storage.cjs')
const { registry, applyInstaller } = require('./models/locations.cjs')
const { recover } = require('./models/migration.cjs')
const { locationBridge } = require('./models/location-bridge.cjs')
const { createModelService } = require('./models/service.cjs')
const { createGeneration } = require('./generation/service.cjs')
const { createAgreement } = require('./agreement.cjs')
const { createInspector } = require('./inspector.cjs')
const { createHub } = require('./hub.cjs')
const { visionAsset } = require('./vision.cjs')
const profiles = new Set(['auto', 'compact', 'standard'])

const site = 'stride://editor/'
const documentURL = site + 'index.html'
app.setName('ImageStride')
if (process.platform === 'win32') app.setAppUserModelId('com.imagestride.studio')
else process.umask(process.umask() | 0o077)
const { shellFiles } = require('./shell-files.cjs')
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'stride',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
])
app.commandLine.appendSwitch('force_high_performance_gpu')
app.commandLine.appendSwitch('disable-background-networking')
const uninstalling = process.platform === 'win32' && process.argv[1]?.startsWith('--imagestride-uninstall=')
if (uninstalling) {
  app.disableHardwareAcceleration()
  // Don't reopen the shader caches the uninstaller is about to remove.
  app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')
}
const primary = app.requestSingleInstanceLock()
if (!primary) {
  if (uninstalling) app.exit(1)
  else app.quit()
}
let win, exporter, catalog, models, generation, updater, updates, storage
let ready = false,
  quitting = false,
  waiting = false
let queued = []
let pending = 0
function requestedFiles(argv) {
  return shellFiles(argv.slice(app.isPackaged ? 1 : 2))
}
async function openFiles(files) {
  if (!files.length) return
  if (!ready) {
    queued.push(...files)
    return
  }
  // Shell-opened photos bypass the IPC bridge. Count their scan as work too.
  if (updates?.locked || quitting) throw Error(tr('正在更新，请稍候。'))
  pending++
  try {
    const key = projectFiles.receive(files)
    if (key) return win.webContents.send('studio:project-open', key)
    const sources = await catalog.scan(files)
    if (sources.length) win.webContents.send('studio:open', sources)
  } catch (error) {
    diagnostics.record('import.failed', { code: diagnostics.errorCode(error) })
    throw error
  } finally {
    pending--
  }
}
function local(e) {
  return (
    !!win &&
    !win.isDestroyed() &&
    e.sender === win.webContents &&
    e.senderFrame === win.webContents.mainFrame &&
    e.senderFrame.url === documentURL
  )
}
function bridge(setProfile, moveInspector, rawCache, cache) {
  exporter = createExporter({ dialog, shell, window: win })
  const hub = createHub(path.join(app.getPath('userData'), 'hub'), () => session.fromPartition('imagestride-library'),
    undefined, path.join(cache, 'hub'))
  updater = createUpdater({
    app,
    shell,
    emit(state) {
      if (!win.isDestroyed() && !win.webContents.isDestroyed())
        win.webContents.send('studio:update-state', state)
    },
  })
  updates = updateBridge({
    updater,
    dialog,
    win,
    busy: () => !ready || quitting || waiting || pending > 0 || exporter.busy || catalog.decoding || generation.busy || models.busy,
    finish() {
      quitting = true
      win.close()
    },
  })
  const filters = () => [
    { name: tr('照片与相机 RAW'), extensions: catalog.extensions },
    { name: tr('相机 RAW'), extensions: raw.rawExtensions },
  ]
  const handlers = {
    ...updates.handlers,
    diagnostics: diagnosticsBridge({ app, dialog, shell, win }),
    setLanguage,
    ...storage.handlers,
    moveInspector,
    setMemoryProfile: setProfile,
    resizeRawCache: catalog.resizeRawCache,
    previewMemory: () => {
      const { ramGiB, availableGiB } = previewMemory()
      // releaseIdle refuses to interrupt an active or queued inference.
      if (availableGiB <= Math.max(1.75, Math.min(5, ramGiB * 0.1))) models?.releaseIdle()
      return { ramGiB, availableGiB }
    },
    projectPage: () => shell.openExternal('https://github.com/handsomer89/ImageStride'),
    openHelp: async () => {
      const folder = app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '../dist/windows')
      const error = await shell.openPath(path.join(folder, 'help', 'index.html'))
      if (error) throw Error(tr('无法打开本地帮助文档，请检查安装文件。'))
    },
    hubPage: () => shell.openExternal('https://github.com/handsomer89/ImageStride-Hub'),
    hubRead: (request) => hub.read(request),
    hubSources: (change) => hub.configure(change),
    hubStats: (request) => hub.stats(request),
    project: projectFiles.project,
    exportOwner: catalog.exportOwner,
    cachedExportRaws: catalog.cachedExportRaws,
    prepareExport: (id, limit) => {
      // Recheck at admission. The current disk write is expected to be busy.
      if (id !== null && (models.busy || generation.busy || catalog.decoding ||
          previewMemory().availableGiB * 1024 ** 3 < 2 * 1024 ** 3 + limit)) return
      catalog.prepareExport(id, limit)
    },
    recordExports: catalog.recordExports,
    load: async (view) => {
      // Consume a shell-open request once, after consent but before choosing
      // the first React screen. Photo arguments still use the import flow.
      if (!ready && view === 'workspace') {
        await projectFiles.upgrade()
        const key = projectFiles.receive([...new Set(queued)])
        if (key) {
          queued.splice(0)
          const result = await projectFiles.project('incoming', { value: key, presetRevision: '' })
          if (result?.snapshot) return result.snapshot
        }
      }
      return catalog.loadTransfer(view, view ? '' : undefined)
    },
    storeLayerMaster: (png) => catalog.storeLayerMaster(png, true),
    loadLayerMaster: (id) => catalog.loadLayerMaster(id),
    cameraInfo: (id) => catalog.cameraInfo(id),
    rawCache: (enabled) => rawCache.configure(enabled),
    rawIndex: (id) => catalog.rawIndex(id).catch(() => {
      throw Error(tr('原片无法读取或在导入期间发生了变化'))
    }),
    photoInfo: (id) => catalog.photoInfo(id),
    savePresets: catalog.savePresets,
    saveDelta: (change) => catalog.saveDelta(change),
    save: (lib) => catalog.saveTransfer(lib),
    pick: async (folder) => {
      const result = await dialog.showOpenDialog(
        win,
        folder
          ? { title: tr('导入文件夹中的照片'), properties: ['openDirectory', 'multiSelections'] }
          : { title: tr('导入照片'), properties: ['openFile', 'multiSelections'], filters: filters() },
      )
      if (result.canceled) return []
      const sources = await catalog.scan(result.filePaths)
      if (folder && sources.length) sources[0].folderName = path.basename(result.filePaths[0])
      return sources
    },
    drop: (files) => {
      const key = projectFiles.receive(files)
      return key ? { projectKey: key } : catalog.scan(files)
    },
    show: (id) => shell.showItemInFolder(catalog.reveal(id)),
    copy: (id) => catalog.copy(id),
    discard: (ids) => catalog.discard(ids),
    originalAvailable: (id, exportOnly) => catalog.originalAvailable(id, exportOnly === true),
    locate: (id, folder) => catalog.relocate(id, dialog, win, filters(), folder === true),
    output: () => exporter.pickExportFolder(),
    writePart: (part) => exporter.writePart(part),
    write: (folder, name, bytes) => exporter.writeExport(folder, name, bytes),
    reveal: (folder) => exporter.revealExport(folder),
  }
  const failures = new Map([
    ['pick', 'import.failed'], ['drop', 'import.failed'], ['rawIndex', 'import.failed'],
    ['saveDelta', 'project.save.failed'], ['save', 'project.save.failed'], ['load', 'project.load.failed'], ['write', 'export.write.failed'], ['writePart', 'export.write.failed'],
  ])
  for (const [name, handler] of Object.entries(handlers)) {
    ipcMain.handle('studio:' + name, async (event, ...args) => {
      if (!local(event)) throw new Error(tr('无法识别请求的窗口'))
      if (updates.locked) throw Error(tr('正在更新，请稍候。'))
      if (Object.hasOwn(updates.handlers, name)) return handler(...args)
      pending++
      try {
        const result = await handler(...args)
        if (name === 'load') diagnostics.record('project.loaded')
        return result
      } catch (error) {
        if (failures.has(name) && error?.name !== 'AbortError')
          diagnostics.record(failures.get(name), { code: diagnostics.errorCode(error) })
        throw error
      } finally {
        pending--
      }
    })
  }
  ipcMain.on('studio:diagnosticEvent', (event, name, fields) => {
    if (local(event) && !quitting) rendererEvent(name, fields)
  })
  ipcMain.on('studio:ready', (e) => {
    if (!local(e)) return
    ready = true
    diagnostics.record('app.ready')
    openFiles([...new Set(queued.splice(0))]).catch(() => dialog.showErrorBox(tr('导入失败'), tr('无法读取指定的照片。')))
  })
  ipcMain.on('studio:closed', (e, ok) => {
    if (!local(e) || !waiting) return
    waiting = false
    if (ok) {
      quitting = true
      win.close()
    }
  })
}
async function boot() {
  if (app.isPackaged && process.platform === 'win32') {
    const { organizePortable } = require('./update-portable.cjs')
    if (await organizePortable(app, requestedFiles(process.argv)).catch(() => false)) return app.quit()
  }
  const dir = app.getPath('userData')
  fs.mkdirSync(dir, { recursive: true })
  const preferences = path.join(dir, 'window.json')
  let prefs = {}
  try {
    prefs = JSON.parse(fs.readFileSync(preferences, 'utf8'))
  } catch {}
  if (!prefs || typeof prefs !== 'object') prefs = {}
  let profile = profiles.has(prefs.memory) ? prefs.memory : 'auto'
  const lowMemory =
    process.argv.includes('--compact-memory') ||
    profile === 'compact' ||
    (profile === 'auto' && os.totalmem() < 20 * 1024 ** 3)
  const agreement = createAgreement({ app, dir })
  function saveSettings(width, height, next = profile) {
    const staging = preferences + '.' + require('node:crypto').randomUUID()
    try {
      fs.writeFileSync(
        staging,
        JSON.stringify({
          width,
          height,
          maximized: win.isMaximized(),
          memory: next,
          inspector: inspector.placement(),
        }),
        { flag: 'wx' },
      )
      fs.renameSync(staging, preferences)
    } catch (error) {
      try {
        fs.unlinkSync(staging)
      } catch {}
      throw error
    }
    profile = next
  }
  const ses = session.defaultSession
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  ses.setPermissionCheckHandler(() => false)
  ses.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_details, cb) => cb({ cancel: true }),
  )
  let html
  protocol.handle('stride', async (request) => {
    if (request.method !== 'GET') return new Response(null, { status: 405 })
    if (request.url === agreement.url) return agreement.page()
    if (!agreement.accepted || !catalog) return new Response(null, { status: 403 })
    if (request.url === documentURL)
      return new Response(html, {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy':
            "default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' stride://editor/vision/vision_wasm_internal.js; worker-src blob: data:; style-src 'unsafe-inline'; img-src data: blob: stride://editor/thumbnail/; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none';",
        },
      })
    if (request.url.startsWith(site + 'vision/'))
      return storage.guard(visionAsset)(request.url.slice((site + 'vision/').length), models.store)
        .catch(() => new Response(null, { status: 503 }))
    if (request.url.startsWith(thumbnailBase)) {
      try {
        const image = catalog.thumbnail(request.url)
        if (image)
          return new Response(image.data, {
            headers: {
              'Content-Type': image.type,
              'Cache-Control': 'no-store',
              'Cross-Origin-Resource-Policy': 'same-origin',
              'X-Content-Type-Options': 'nosniff',
            },
          })
      } catch {
        // A failed local read must not expose catalog details to the page.
      }
      return new Response(null, { status: 404 })
    }
    if (request.url.startsWith(site + 'linear-revision/')) {
      const id = request.url.slice((site + 'linear-revision/').length)
      if (/^[0-9a-f-]{36}$/i.test(id) && !updates?.locked && !quitting) {
        try {
          return new Response(await linearRevision(catalog, id), { headers: { 'Cache-Control': 'no-store' } })
        } catch { /* No paths or filesystem errors in the renderer. */ }
      }
      return new Response(null, { status: 404 })
    }
    if (request.url.startsWith(site + 'linear/')) {
      const route = /^([0-9a-f-]{36})\?fbdd=([012])(&recover=1)?(&index=1)?$/i.exec(request.url.slice((site + 'linear/').length))
      if (!route || updates?.locked || quitting) return new Response(null, { status: 403 })
      pending++
      try {
        // Older catalogue providers do not yet attach the camera summary.
        // Do not run a speculative decode that would have to be repeated.
        if (route[4] && catalog.readRawLinear && !raw.linearCamera)
          return new Response(null, { status: 409 })
        const revision = await linearRevision(catalog, route[1])
        const { camera, ...frame } = await readPrecisionRaw(catalog, route[1], {
          fbdd: Number(route[2]), recover: !!route[3], signal: request.signal,
        })
        if (revision !== await linearRevision(catalog, route[1])) return new Response(null, { status: 409 })
        if (route[4]) {
          await catalog.captureLinearImport(route[1], camera)
          if (revision !== await linearRevision(catalog, route[1])) return new Response(null, { status: 409 })
        }
        return frameResponse(frame, revision)
      } catch (error) {
        if (!request.signal.aborted) diagnostics.record('precision.source.failed', { code: diagnostics.errorCode(error) })
        return new Response(null, { status: 422 })
      } finally {
        pending--
      }
    }
    if (request.url.startsWith(site + 'photo/')) {
      const route = /^([0-9a-f-]{36})(?:\?fbdd=([012])(&recover=1)?(?:&(cacheOnly|export)=1)?)?$/i.exec(
        request.url.slice((site + 'photo/').length),
      )
      if (route && !updates?.locked && !quitting) {
        const mode = route[4]?.toLowerCase()
        pending++
        try {
          const bytes = await catalog.read(route[1], Number(route[2] ?? 0), !!route[3], mode === 'cacheonly',
            request.signal, mode === 'export')
          return new Response(bytes, {
            headers: { 'Cache-Control': 'no-store', 'Content-Type': 'application/octet-stream' },
          })
        } catch (error) {
          if (mode !== 'cacheonly' && !request.signal.aborted)
            diagnostics.record('photo.failed', { code: diagnostics.errorCode(error) })
          return new Response(null, { status: 422 })
        } finally {
          pending--
        }
      }
    }
    return new Response(null, { status: 404 })
  })
  const mac = process.platform === 'darwin'
  // Leave the editor's Command shortcuts to the renderer. Text fields use
  // native edit actions from the separate menu without global accelerators.
  Menu.setApplicationMenu(mac ? Menu.buildFromTemplate([
    { role: 'appMenu' },
    { role: 'editMenu', submenu: ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll']
      .map(role => ({ role, accelerator: null })) },
    { role: 'windowMenu' },
  ]) : null)
  win = new BrowserWindow({
    title: 'ImageStride',
    width: prefs.width || 1500,
    height: prefs.height || 960,
    minWidth: 1024,
    minHeight: 668,
    show: false,
    backgroundColor: '#151618',
    ...(mac ? {} : {
      icon: process.platform === 'win32' ? path.join(__dirname, 'icon.ico')
        : app.isPackaged ? path.join(process.resourcesPath, 'icon.png') : undefined,
      titleBarStyle: 'hidden',
      titleBarOverlay: { color: '#1b1c1f', symbolColor: '#d8d9dc', height: 44 },
    }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      additionalArguments: [
        '--studio-version=' + app.getVersion(),
        '--studio-memory=' + (lowMemory ? 'compact' : 'normal'),
        '--studio-profile=' + profile,
        ...(process.argv.includes('--compact-memory') ? ['--studio-limit-detail'] : []),
      ],
    },
  })
  const inspector = createInspector(
    win,
    screen,
    prefs.inspector,
    () => !!catalog && !quitting && !waiting && win.webContents.getURL() === documentURL,
  )
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.on('render-process-gone', () => {
    ready = false
    waiting = false
    void exporter?.close()
    void generation?.release()
  })
  win.webContents.on('did-start-loading', () => {
    ready = false
  })
  win.on('close', (e) => {
    if (updates?.locked && !quitting) {
      e.preventDefault()
      return
    }
    if (!catalog) {
      quitting = true
      return
    }
    if (ready && !quitting && !win.webContents.isCrashed()) {
      e.preventDefault()
      if (waiting) return
      waiting = true
      win.webContents.send('studio:closing')
      setTimeout(() => {
        if (!waiting || win.isDestroyed()) return
        waiting = false
        const choice = dialog.showMessageBoxSync(win, {
          message: tr('项目尚未确认保存，仍要退出吗？'),
          buttons: [tr('继续等待'), tr('退出')],
          defaultId: 0,
          cancelId: 0,
        })
        if (choice === 1) {
          quitting = true
          win.close()
        }
      }, 12000).unref()
      return
    }
    // Closing before studio:ready cancels the in-flight document navigation.
    // A cancelled save prompt returns above and must never mark us as quitting.
    quitting = true
    const { width, height } = win.getNormalBounds()
    try {
      saveSettings(width, height)
    } catch {}
  })
  win.once('ready-to-show', () => {
    if (prefs.maximized !== false) win.maximize()
    win.show()
  })
  if (!(await agreement.require(win, ipcMain)) || quitting || win.isDestroyed()) return
  const install = process.platform === 'darwin' && app.isPackaged
    ? path.resolve(process.resourcesPath, '../..') : path.dirname(process.execPath)
  const windows = app.isPackaged && process.platform === 'win32'
  const layout = await storageLayout(dir, install, windows)
  diagnostics.start({
    dir: layout.cache, version: app.isPackaged ? app.getVersion() : require('../package.json').version,
    compact: lowMemory, profile,
  })
  // Observe fatal exceptions without changing Electron's handling or saving stacks.
  process.on('uncaughtExceptionMonitor', (error) => {
    diagnostics.record('main.crash', { code: diagnostics.errorCode(error) })
  })
  app.on('render-process-gone', (_event, _contents, details) => {
    if (!quitting && details.reason !== 'clean-exit')
      diagnostics.record('renderer.crash', { code: details.reason, exitCode: details.exitCode })
  })
  app.on('child-process-gone', (_event, details) => {
    if (quitting || details.reason === 'clean-exit' || details.reason === 'killed') return
    // Our inference client already handles its worker's exit with model context.
    if (details.type === 'Utility' && details.name === 'ImageStride · 本地推理') return
    if (details.type === 'GPU' || details.type === 'Utility')
      diagnostics.record(details.type === 'GPU' ? 'gpu.crash' : 'utility.crash',
        { code: details.reason, exitCode: details.exitCode })
  })
  html = fs.readFileSync(path.join(__dirname, '../dist/windows/index.html'))
  const rawCache = createRawCache(layout.cache, lowMemory, dir)
  const locations = registry(dir, install, true, layout)
  try {
    if (locations.damaged) throw Error()
    await recover(locations)
    await locations.upgrade()
    if (windows) await applyInstaller(locations, process.resourcesPath)
  } catch {
    dialog.showErrorBox('ImageStride', tr('未能应用安装时选择的模型位置，请在设置中重新选择'))
  }
  catalog = openWorkspace({ profile: dir, install, root: layout.root, windows,
    documents: app.getPath('documents') }, raw, lowMemory, rawCache)
  projectFiles = projectBridge(catalog, dialog, win, shell)
  models = createModelService({ app, dialog, utilityProcess, win, locations, compact: lowMemory })
  generation = createGeneration({
    locations,
    app,
    win,
    dialog,
    catalog,
    compact: lowMemory,
    beforeRun: () => models.releaseBeforeGeneration(),
  })
  storage = locationBridge({ locations, models, generation, dialog, win })
  bridge((next) => {
    if (!profiles.has(next)) throw Error(tr('无效的内存模式'))
    const { width, height } = win.getNormalBounds()
    saveSettings(width, height, next)
    return profile
  }, inspector.move, rawCache, layout.cache)
  queued.push(...requestedFiles(process.argv))
  try {
    await win.loadURL(documentURL)
  } catch (error) {
    if (!quitting) throw error
  }
}
if (primary && uninstalling) {
  // Only the interactive Windows uninstaller enters this branch. Never open
  // the editor, project, model services or updater as part of removing data.
  app.whenReady()
    .then(() => require('./uninstall.cjs').uninstall(app, dialog, session))
    .then(complete => app.exit(complete ? 0 : 1), () => app.exit(1))
} else if (primary) {
  if (process.platform === 'darwin') {
    // Finder may deliver open-file before app.whenReady or consent.
    app.on('open-file', (event, file) => {
      event.preventDefault()
      openFiles(shellFiles([file])).catch(() => dialog.showErrorBox(tr('导入失败'), tr('无法读取指定的照片。')))
    })
    app.on('activate', () => {
      if (!win || win.isDestroyed() || quitting) return
      if (win.isMinimized()) win.restore()
      win.focus()
    })
  }
  app.on('second-instance', (_, argv) => {
    if (win?.isMinimized()) win.restore()
    win?.focus()
    openFiles(requestedFiles(argv)).catch(() => dialog.showErrorBox(tr('导入失败'), tr('无法读取指定的照片。')))
  })
  app
    .whenReady()
    .then(boot)
    .catch(async (e) => {
      diagnostics.record('app.failed', { code: diagnostics.errorCode(e) })
      await Promise.race([diagnostics.flush(), new Promise((resolve) => setTimeout(resolve, 250))])
      dialog.showErrorBox(tr('ImageStride 启动失败'), e.message)
      app.exit(1)
    })
  app.on('window-all-closed', () => app.quit())
  let shuttingDown
  app.on('will-quit', (event) => {
    if (shuttingDown === 'done' || !catalog) return
    event.preventDefault()
    if (shuttingDown) return
    shuttingDown = 'closing'
    const finish = () => {
      if (shuttingDown === 'done') return
      shuttingDown = 'done'
      app.quit()
    }
    // Stop our own workers before Electron drops its pipes. A disconnected
    // renderer or a blocked driver must never strand the exit handshake.
    const timeout = setTimeout(finish, 5500)
    Promise.allSettled(
      [
        ...[storage, generation, models, raw, exporter, catalog].map((owner) => Promise.resolve().then(() => owner?.close())),
        updater?.cancel(),
      ],
    ).then(() => diagnostics.close()).finally(() => {
      clearTimeout(timeout)
      finish()
    })
  })
}
