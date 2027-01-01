const { contextBridge, ipcRenderer, webUtils } = require('electron')

function listen(channel, fn) {
  const listener = (_event, ...args) => fn(...args)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}
const call = (channel, ...args) => ipcRenderer.invoke('studio:' + channel, ...args)
// The editor reports operation boundaries, never console text, stacks, images
// or identifiers. Limit floods before crossing into the main process.
let windowStart = 0, sent = 0
function diagnosticEvent(name, fields = {}) {
  const now = Date.now()
  if (now - windowStart >= 60000) {
    windowStart = now
    sent = 0
  }
  if (typeof name !== 'string' || name.length > 32 || sent++ >= 240) return
  const data = {}
  for (const key of ['backend', 'model', 'format', 'reason', 'noise', 'code']) {
    const value = fields?.[key]
    if (typeof value === 'string' && /^[a-zA-Z0-9_-]{1,32}$/.test(value)) data[key] = value
  }
  for (const key of ['count', 'failed', 'ms', 'megapixels'])
    if (Number.isFinite(fields?.[key])) data[key] = Math.round(fields[key])
  for (const key of ['fallback', 'cancelled'])
    if (typeof fields?.[key] === 'boolean') data[key] = fields[key]
  try { ipcRenderer.send('studio:diagnosticEvent', name, data) } catch {}
}
// Only expose narrowly typed file operations. No generic IPC or filesystem API.
if (location.href === 'stride://editor/agreement.html')
  contextBridge.exposeInMainWorld('imageStrideAgreement', {
    decide: (accept) => ipcRenderer.invoke('studio:agreement', accept),
  })
// Chromium may reuse the opener's preferences for about:blank. Never
// install a native bridge in the secondary inspector or a blank document.
else if (location.href === 'stride://editor/index.html')
  contextBridge.exposeInMainWorld('imageStride', {
    platform: process.platform,
    visionRuntime: (action) => call('visionRuntime', action),
    setLanguage: (language) => call('setLanguage', language),
    updates: {
      snapshot: () => call('updateSnapshot'),
      onChange: (fn) => listen('studio:update-state', fn),
      check: () => call('updateCheck'),
      cancel: () => call('updateCancel'),
      download: () => call('updateDownload'),
      reveal: () => call('updateReveal'),
      openReleases: () => call('updatePage'),
      requestInstall: () => call('updateRequestInstall'),
    },
    diagnostics: (action) => call('diagnostics', action),
    diagnosticEvent,
    moveInspector: () => call('moveInspector'),
    projectPage: () => call('projectPage'),
    openHelp: () => call('openHelp'),
    hubPage: () => call('hubPage'),
    hubRead: (request) => call('hubRead', request),
    hubSources: (change) => call('hubSources', change),
    hubStats: (request) => call('hubStats', request),
    version: process.argv.find((v) => v.startsWith('--studio-version='))?.split('=')[1],
    compact: process.argv.includes('--studio-memory=compact'),
    limitDetail: process.argv.includes('--studio-limit-detail'),
    memoryProfile: process.argv.find((a) => a.startsWith('--studio-profile='))?.split('=')[1] ?? 'auto',
    previewMemory: () => call('previewMemory'),
    resizeRawCache: bytes => call('resizeRawCache', bytes),
    setMemoryProfile: (profile) => call('setMemoryProfile', profile),
    modelList: () => call('modelList'),
    storageUsage: () => call('storageUsage'),
    clearOldCache: () => call('clearOldCache'),
    reinstallEngine: (edition) => call('reinstallEngine', edition),
    modelLocations: () => call('modelLocations'),
    modelPickLocation: (kind) => call('modelPickLocation', kind),
    modelChangeLocation: (kind, migrate) => call('modelChangeLocation', kind, migrate),
    modelCancelLocation: () => call('modelCancelLocation'),
    modelInstall: (ids, proxy) => call('modelInstall', ids, proxy),
    modelCancel: (id) => call('modelCancel', id),
    modelRemove: (id) => call('modelRemove', id),
    modelImportFolder: () => call('modelImportFolder'),
    modelImport: (id) => call('modelImport', id),
    onModelEvent: (fn) => listen('studio:model-event', fn),
    onDetailProgress: (fn) => listen('studio:detail-progress', fn),
    modelAdapters: () => call('modelAdapters'),
    inference: (data, preferred, sampling) => call('inference', data, preferred, sampling !== false),
    inferenceStop: (requestId) => call('inferenceStop', requestId),
    generation: {
      configure: (profile) => call('generationConfigure', profile),
      models: (action, variant, proxy, approved) =>
        call('generationModels', action, variant, proxy, approved),
      run: (request) => call('generationRun', request),
      cancel: (id) => call('generationCancel', id),
      adopt: (png) => call('generationAdopt', png),
      onState: (fn) => listen('studio:generation-state', fn),
      onProgress: (fn) => listen('studio:generation-progress', fn),
    },
    exportOwner: (id, ids) => call('exportOwner', id, ids),
    cachedExportRaws: (requests) => call('cachedExportRaws', requests),
    prepareExport: (id, limit) => call('prepareExport', id, limit),
    recordExports: (id, ids) => call('recordExports', id, ids),
    onMigration: (fn) => listen('studio:migration', fn),
    savePresets: (change) => call('savePresets', change),
    project: (action, args) => call('project', action, args),
    onProject: (fn) => listen('studio:project-open', fn),
    load: (view) => call('load', view),
    storeLayerMaster: (png) => call('storeLayerMaster', png),
    loadLayerMaster: (id) => call('loadLayerMaster', id),
    cameraInfo: (id) => call('cameraInfo', id),
    rawCache: (enabled) => call('rawCache', enabled),
    photoIndex: (id) => call('photoIndex', id),
    photoInfo: (id) => call('photoInfo', id),
    saveDelta: (change) => call('saveDelta', change),
    save: (library) => call('save', library),
    pickSources: (folder) => call('pick', folder),
    dropped: (files) => call('drop', files.map((f) => webUtils.getPathForFile(f)).filter(Boolean)),
    originalAvailable: (id, exportOnly) => call('originalAvailable', id, exportOnly),
    locate: (id, folder) => call('locate', id, folder),
    copy: (id) => call('copy', id),
    discard: (ids) => call('discard', ids),
    revealPhoto: (id) => call('show', id),
    pickExportFolder: () => call('output'),
    writePart: (part) => call('writePart', part),
    writeExport: (folder, name, bytes) => call('write', folder, name, bytes),
    revealExport: (folder) => call('reveal', folder),
    onOpen: (fn) => listen('studio:open', fn),
    onClose: (fn) => listen('studio:closing', fn),
    ready: () => ipcRenderer.send('studio:ready'),
    finishClose: (ok) => ipcRenderer.send('studio:closed', ok),
  })
