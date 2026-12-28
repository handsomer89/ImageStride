const { contextBridge, ipcRenderer, webUtils } = require('electron')

function listen(channel, fn) {
  const listener = (_event, ...args) => fn(...args)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}
const call = (channel, ...args) => ipcRenderer.invoke('studio:' + channel, ...args)
// Only expose narrowly typed file operations. No generic IPC or filesystem API.
if (location.href === 'stride://editor/agreement.html')
  contextBridge.exposeInMainWorld('imageStrideAgreement', {
    decide: (accept) => ipcRenderer.invoke('studio:agreement', accept),
  })
// Chromium may reuse the opener's preferences for about:blank. Never
// install a native bridge in the secondary inspector or a blank document.
else if (location.href === 'stride://editor/index.html')
  contextBridge.exposeInMainWorld('imageStride', {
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
    setMemoryProfile: (profile) => call('setMemoryProfile', profile),
    modelList: () => call('modelList'),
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
    load: (view) => call('load', view),
    storeLayerMaster: (png) => call('storeLayerMaster', png),
    loadLayerMaster: (id) => call('loadLayerMaster', id),
    cameraInfo: (id) => call('cameraInfo', id),
    rawCache: (enabled) => call('rawCache', enabled),
    rawIndex: (id) => call('rawIndex', id),
    photoInfo: (id) => call('photoInfo', id),
    save: (library) => call('save', library),
    pickSources: (folder) => call('pick', folder),
    dropped: (files) => call('drop', files.map((f) => webUtils.getPathForFile(f)).filter(Boolean)),
    locate: (id) => call('locate', id),
    copy: (id) => call('copy', id),
    revealPhoto: (id) => call('show', id),
    pickExportFolder: () => call('output'),
    writeExport: (folder, name, bytes) => call('write', folder, name, bytes),
    revealExport: (folder) => call('reveal', folder),
    onOpen: (fn) => listen('studio:open', fn),
    onClose: (fn) => listen('studio:closing', fn),
    ready: () => ipcRenderer.send('studio:ready'),
    finishClose: (ok) => ipcRenderer.send('studio:closed', ok),
  })
