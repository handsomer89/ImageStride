'use strict'

const os = require('node:os')
const { definition, resolveIds } = require('./manifest.cjs')

// Match the desktop's automatic memory profile. The installer uses these
// same two plans at build time; sizes always include dependencies once.
const standardMemory = 20 * 1024 ** 3

function modelPlan(tier) {
  if (tier !== 'light' && tier !== 'standard') throw Error('未知模型方案')
  const light = tier === 'light'
  const ids = resolveIds([
    'face',
    'yunet',
    light ? 'pose-lite' : 'pose-heavy',
    'segment',
    'matte',
    ...(light ? ['quick'] : ['denoise', 'detail', 'smooth']),
  ])
  const bytes = ids.reduce((total, id) => total + definition(id).bytes, 0)
  return { tier, ids, bytes }
}

function recommendedModels(totalBytes = os.totalmem()) {
  return modelPlan(Number.isFinite(totalBytes) && totalBytes >= standardMemory ? 'standard' : 'light')
}

module.exports = { recommendedModels, modelPlan, standardMemory }
