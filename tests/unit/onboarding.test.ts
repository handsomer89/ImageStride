import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { manifest, definition } from '../../desktop/models/manifest.cjs'
import { modelPlan } from '../../desktop/models/recommend.cjs'
import { automaticPreferences } from '../../src/core/strategies.ts'
import { planProgress } from '../../src/features/models/downloadPlan.ts'
import { hardwareDelegate } from '../../src/engine/portrait/visionDevice.ts'
import type { ModelId, ModelInfo } from '../../src/platform/modelTypes.ts'

const ready =
  (...ids: ModelId[]) =>
  (id: ModelId) =>
    ids.includes(id)
const catalog = manifest as ModelInfo[]

test('automatic algorithms can fall back to available models but honor the selected tier when both exist', () => {
  const light = automaticPreferences('light', ready())
  const standard = automaticPreferences('standard', ready())
  assert.deepEqual(
    [light.pose, light.cutout, light.upscale, light.noise],
    ['lite', 'matte', 'quick', 'denoise'],
  )
  assert.deepEqual([standard.pose, standard.upscale], ['heavy', 'detail'])
  const installed = ready('pose-heavy', 'detail', 'biref-lite', 'drunet')
  const upgraded = automaticPreferences('light', installed)
  assert.deepEqual(
    [upgraded.pose, upgraded.upscale, upgraded.cutout, upgraded.noise],
    ['heavy', 'detail', 'biref-lite', 'drunet'],
  )
  const both = ready('pose-heavy', 'pose-lite', 'detail', 'quick')
  for (const tier of ['light', 'standard'] as const) {
    const { pose, upscale } = automaticPreferences(tier, both)
    assert.deepEqual([pose, upscale], tier === 'light' ? ['lite', 'quick'] : ['heavy', 'detail'])
  }
  const compact = automaticPreferences('standard', ready('pose-lite', 'quick'))
  assert.equal(compact.pose, 'lite')
  assert.equal(compact.upscale, 'quick')
})

test('model confirmations total unique dependencies and never double count verified or partial files', () => {
  const encoder = definition('sam-encoder').bytes
  const decoder = definition('sam-decoder').bytes
  const plan = planProgress(catalog, ['sam-encoder', 'sam-decoder', 'sam-encoder'], {
    'sam-encoder': { id: 'sam-encoder', state: 'ready', total: encoder, received: encoder },
    'sam-decoder': { id: 'sam-decoder', state: 'error', total: decoder, received: 8192 },
  })
  assert.equal(plan.total, encoder + decoder)
  assert.equal(plan.pending, decoder)
  assert.equal(plan.received, encoder + 8192)
  assert.equal(plan.saved, 8192)
  assert.equal(plan.active.length, 0)
  assert.deepEqual(
    plan.failed.map(({ id }) => id),
    ['sam-decoder'],
  )
  const { items, active } = planProgress(catalog, ['smooth'], {
    face: { id: 'face', state: 'downloading', total: definition('face').bytes, received: 256 },
    smooth: { id: 'smooth', state: 'queued', total: definition('smooth').bytes, received: 0 },
  })
  assert.equal(items.length, 2)
  assert.deepEqual(
    active.map(({ id }) => id),
    ['face', 'smooth'],
  )
})

test('legacy profile preserves opt-outs until explicitly restored and never downloads from an installer marker', async () => {
  const hooks = registerHooks({
    resolve(name, ctx, next) {
      if (ctx.parentURL?.includes('/platform/models.ts')) {
        if (name === './desktop')
          return {
            shortCircuit: true,
            url: 'data:text/javascript,' + encodeURIComponent('export const desktop = globalThis.bridge'),
          }
        if (name.startsWith('../') && !name.endsWith('.ts')) return next(name + '.ts', ctx)
      }
      return next(name, ctx)
    },
  })
  const storage = new Map([
    ['pose-quality', 'lite'],
    ['group-detection', 'off'],
    ['ImageStride.DirectML', 'cpu'],
  ])
  let installs = 0
  let installed = ['face', 'pose-lite', 'quick']
  const plan = modelPlan('standard')
  Object.assign(globalThis, {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
    bridge: {
      modelList: async () => ({
        catalog,
        states: installed.map((id) => ({ id, state: 'ready' })),
        plans: [modelPlan('light'), plan],
        initial: plan.ids,
        initialMode: 'standard',
      }),
      onModelEvent: () => {},
      modelInstall: () => {
        installs++
      },
    },
  })
  try {
    const api = await import('../../src/platform/models.ts')
    assert.deepEqual(await api.initModels(), plan.ids.filter((id: string) => id !== 'face'))
    assert.equal(api.models().tier, 'standard')
    assert.equal(storage.get('model-bundle'), 'standard')
    api.chooseBundle('light')
    assert.equal(storage.get('model-bundle'), 'light')
    api.chooseBundle('standard')
    assert.equal(installs, 0)
    assert.equal(api.models().automatic, false)
    assert.equal(api.models().preferences.pose, 'lite')
    assert.equal(api.models().preferences.faces, 'base')
    assert.equal(storage.has('model-strategies'), false)
    api.chooseBundle('light')
    installed = ['pose-heavy']
    await api.refreshModels()
    assert.equal(api.installed('face'), false)
    assert.equal(api.installed('pose-heavy'), true)
    assert.equal(api.models().tier, 'light')
    assert.equal(api.models().automatic, false)
    assert.equal(api.models().preferences.pose, 'lite')
    assert.equal(installs, 0)
    installed = ['face', 'pose-lite', 'quick']
    await api.refreshModels()
    api.chooseBundle('standard')
    api.setPreferences()
    assert.equal(api.models().automatic, true)
    assert.equal(api.models().preferences.pose, 'lite') // only the lightweight variant is installed
    assert.equal(api.preferredAdapter(), 'cpu')
    assert.equal(storage.get('group-detection'), 'off')
    assert.equal(installs, 0)
  } finally {
    hooks.deregister()
    Reflect.deleteProperty(globalThis, 'bridge')
    Reflect.deleteProperty(globalThis, 'localStorage')
  }
})

test('MediaPipe accepts only an identified hardware renderer and releases the probe context', () => {
  let releases = 0
  let name = ''
  class Canvas {
    getContext(kind: string, options: WebGLContextAttributes) {
      assert.equal(kind, 'webgl2')
      assert.ok(options.failIfMajorPerformanceCaveat)
      return {
        getExtension: (ext: string) =>
          ext === 'WEBGL_lose_context'
            ? { loseContext: () => releases++ }
            : name
              ? { UNMASKED_RENDERER_WEBGL: 1 }
              : null,
        getParameter: () => name,
      }
    }
  }
  Object.assign(globalThis, { OffscreenCanvas: Canvas })
  try {
    for (name of [
      '',
      'ANGLE (Google, SwiftShader)',
      'llvmpipe',
      'Microsoft Basic Render Driver',
      'WARP',
      'lavapipe',
    ])
      assert.equal(hardwareDelegate(), false)
    name = 'ANGLE (Intel, Iris Xe, Direct3D11)'
    assert.equal(hardwareDelegate(), true)
    assert.equal(releases, 7)
  } finally {
    Reflect.deleteProperty(globalThis, 'OffscreenCanvas')
  }
})

test('user-selected bundle totals and entry names agree with the bundled guide and product docs', () => {
  for (const file of ['README.md', 'README.en.md', 'docs/model-sources.md', 'public/help/generation.js']) {
    const content = readFileSync(new URL('../../' + file, import.meta.url), 'utf8')
    assert.ok(content.includes(file === 'README.en.md' ? 'Settings → AI models' : '常用模型'), file)
    for (const tier of ['light', 'standard']) {
      const plan = modelPlan(tier)
      const size = (plan.bytes / 2 ** 20).toFixed(1) + ' MiB'
      assert.ok(content.includes(size), file + ' ' + size)
      assert.equal(planProgress(catalog, plan.ids, {}).total, plan.bytes)
    }
  }
})
