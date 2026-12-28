'use strict'

const { definition, resolveIds } = require('./manifest.cjs')

// Download bundles are explicit user choices, independent of execution budgets.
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

module.exports = { modelPlan }
