'use strict'

// Only the utility process loads ORT. Advertising an EP in a JS type or in
// listSupportedBackends with bundled=false does not make its DLLs available.
const cpu = { name: 'cpu', label: 'CPU' }
const directML = { name: 'dml', label: 'DirectML' }
const retryDelay = 15 * 60 * 1000

function availableProviders(ort) {
  const available = new Set()
  try {
    for (const entry of ort.listSupportedBackends()) if (entry.bundled === true) available.add(entry.name)
  } catch {
    // Unknown native binding: restrict to CPU rather than report a phantom GPU.
  }
  return { directML: available.has(directML.name) }
}

// Any future provider needs an explicit manifest/packaging check, its own
// mapping of physical adapters to EP options and an output compatibility test.
function attempts(input, providers) {
  const cards = input.gpu && providers.directML ? input.deviceIds ?? [undefined] : []
  const gpu = cards.map((deviceId) => ({ ...directML, deviceId }))
  return input.cpuFirst ? [cpu, ...gpu] : [...gpu, cpu]
}

module.exports = { attempts, availableProviders, retryDelay }
