'use strict'

// Only the utility process loads ORT. An EP listed with bundled=false
// does not make its DLLs available.
const cpu = { name: 'cpu', label: 'CPU' }
const retryDelay = 15 * 60 * 1000

function availableProviders(ort) {
  const available = new Set()
  try {
    for (const entry of ort.listSupportedBackends()) if (entry.bundled === true) available.add(entry.name)
  } catch {
    available.clear()
  }
  return { directML: available.has('dml'), coreML: available.has('coreml') }
}

// Keep the existing numeric DXGI IDs. Neither a CUDA ordinal nor a Core ML
// session has a DXGI ID. Only the main process can populate these routes.
function route(provider, deviceId) {
  if (provider === 'coreml' || provider === 'CoreML') return 'coreml'
  if (provider === 'cuda' || provider === 'CUDA') return 'cuda-' + deviceId
  return deviceId
}
function cardRoute(card) {
  return route(card.provider, card.deviceId)
}
function attempts(input, providers) {
  const gpu = []
  for (const id of input.gpu ? input.deviceIds ?? [] : []) {
    if (providers.directML && Number.isInteger(id) && id >= 0 && id < 32)
      gpu.push({ name: 'dml', label: 'DirectML', deviceId: id })
    else if (providers.coreML && id === 'coreml')
      gpu.push({ name: 'coreml', label: 'CoreML' })
    else if (input.cudaDirectory && typeof id === 'string' && /^cuda-([0-9]|[12][0-9]|3[01])$/.test(id))
      gpu.push({ name: 'cuda', label: 'CUDA', deviceId: Number(id.slice(5)) })
  }
  return input.cpuFirst ? [cpu, ...gpu] : [...gpu, cpu]
}

module.exports = { attempts, availableProviders, retryDelay, route, cardRoute }
