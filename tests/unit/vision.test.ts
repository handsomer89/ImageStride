import test from 'node:test'
import assert from 'node:assert/strict'
import { visionAsset } from '../../desktop/vision.cjs'
import { manifest, resolveIds } from '../../desktop/models/manifest.cjs'
import { installSelection } from '../../desktop/models/selection.cjs'
import { selectedModels, toggleModel } from '../../src/features/models/downloadPlan.ts'
import type { ModelId } from '../../src/platform/modelTypes.ts'
import { validRequest } from '../../desktop/ai/client.cjs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'

test('only the pinned loader, WASM runtime and local verified MediaPipe files are routable', async () => {
  const seen: string[] = []
  const absent = {
    path(id: string) {
      seen.push(id)
      throw Error('uninstalled')
    },
  }
  for (const name of [
    '../main.cjs',
    '/face_landmarker.task',
    'constructor',
    'vision_wasm_internal.js?x=1',
    'joint_20210926.pth',
    'modnet.onnx',
    'birefnet_fp16.onnx',
    'birefnet_lite_fp16.onnx',
    'face_detection_yunet_2023mar.onnx',
    'sam2.1_hiera_small_encoder.onnx',
    'sam2.1_hiera_small_decoder.onnx',
  ]) {
    assert.equal((await visionAsset(name, absent)).status, 404)
  }
  assert.deepEqual(seen, [])
  for (const name of [
    'face_landmarker.task',
    'pose_landmarker_lite.task',
    'pose_landmarker_heavy.task',
    'selfie_multiclass_256x256.tflite',
  ]) {
    assert.equal((await visionAsset(name, absent)).status, 404)
  }
  assert.deepEqual(seen, ['face', 'pose-lite', 'pose-heavy', 'segment'])
  const wasm = await visionAsset('vision_wasm_internal.wasm')
  assert.equal(wasm.headers.get('content-type'), 'application/wasm')
  assert.ok(WebAssembly.validate(await wasm.arrayBuffer()))
})

test('model catalog has a single digest per file and domestic-first HTTPS, no URL entry point', () => {
  const keys = new Set()
  for (const m of manifest) {
    assert.equal(keys.has(m.id), false)
    keys.add(m.id)
    assert.match(m.sha256, /^[0-9a-f]{64}$/)
    assert.ok(Number.isSafeInteger(m.bytes) && m.bytes > 0)
    assert.match(m.file, /^[a-z0-9_-]+(?:\.[0-9]+_[a-z0-9_-]+)?\.(task|tflite|pth|pth\.tar|pt|onnx)$/)
    assert.ok(
      ['www.modelscope.cn', 'hf-mirror.com', 'gh-proxy.com'].includes(new URL(m.sources[0].url).hostname),
    )
    for (const s of m.sources) assert.equal(new URL(s.url).protocol, 'https:')
  }
  assert.deepEqual(resolveIds(['abpn', 'yunet']), ['face', 'abpn', 'yunet'])
  assert.throws(() => resolveIds(['https://example.com/model']))
  assert.throws(() => resolveIds(['__proto__']))
})
test('点击选物采用同一版本的配套文件，先编码再解码，勾选或取消任一项都同步更新整组', () => {
  const pair: ModelId[] = ['sam-encoder', 'sam-decoder']
  const rows = selectedModels(manifest, ['sam-decoder'])
  assert.equal(manifest.length, 19)
  assert.equal(
    manifest.reduce((n, m) => n + m.bytes, 0),
    1509768406,
  )
  assert.deepEqual(
    rows.map((m) => m.id),
    pair,
  )
  assert.deepEqual(resolveIds(['sam-decoder', 'sam-encoder', 'sam-decoder']), pair)
  assert.deepEqual(resolveIds(['sam-encoder']), ['sam-encoder'])
  assert.deepEqual(
    rows.map((m) => m.bytes),
    [138018779, 16508159],
  )
  const revision = '147fac7377264ca3a8942e681b8016a74d7d93bf'
  const base = 'agriggio/smart-onnx-models/resolve/' + revision + '/'
  for (const model of manifest.filter((m) => pair.includes(m.id))) {
    assert.equal(model.license, 'Apache-2.0')
    assert.equal(model.file, 'sam2.1_hiera_small_' + model.id.slice(4) + '.onnx')
    assert.deepEqual(
      model.sources.map((s) => s.url),
      ['https://hf-mirror.com/' + base + model.file, 'https://huggingface.co/' + base + model.file],
    )
  }
  for (const id of pair) {
    const request = toggleModel(manifest, ['face'], id)
    assert.deepEqual(
      selectedModels(manifest, request).map((m) => m.id),
      ['face', ...pair],
    )
    for (const other of pair) {
      assert.deepEqual(toggleModel(manifest, request, other), ['face'])
      assert.deepEqual(toggleModel(manifest, ['face', ...pair], other), ['face'])
    }
  }
  assert.deepEqual(toggleModel(manifest, ['abpn', 'sface', 'sam-decoder'], 'face'), ['sam-decoder'])
  assert.deepEqual(selectedModels(manifest, []), [])
})
test('安装向导各项与下载清单的字节数一致，点击选物只用一个复选框登记两个组件', async () => {
  const nsis = await readFile(new URL('../../desktop/installer/models.nsh', import.meta.url), 'utf8')
  const controls = [...nsis.matchAll(/!insertmacro ISModelCheck Sam\s+.*$/gm)]
  assert.equal(controls.length, 1)
  const additions = [...nsis.matchAll(/!insertmacro ISModelAdd ([a-z-]+) (\d+)/g)]
  for (const [, id, size] of additions) {
    assert.equal(Number(size), manifest.find((m) => m.id === id)?.bytes, id)
  }
  assert.deepEqual(
    additions.map((m) => m[1]).filter((id) => id.startsWith('sam-')),
    resolveIds(['sam-decoder']),
  )
  const bytes = selectedModels(manifest, ['sam-decoder']).reduce((n, m) => n + m.bytes, 0)
  assert.ok(controls[0][0].includes((bytes / 1048576).toFixed(1) + ' MiB'))
})
test('installer selections are one-shot, reject untrusted IDs and never enable a proxy', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'stride-choices-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const profile = join(dir, 'profile')
  await mkdir(profile)
  const path = join(dir, 'model-selection.ini')
  assert.deepEqual(installSelection(dir, profile), [])
  await writeFile(path, '[models]\r\nbatch=134427141514563879\r\nids=face,matte,proxy\r\n')
  assert.deepEqual(installSelection(dir, profile), [])
  await writeFile(path, '[models]\r\nbatch=134427141514563879\r\nids=face,pose-heavy,abpn\r\n')
  assert.deepEqual(installSelection(dir, profile), ['face', 'pose-heavy', 'abpn'])
  assert.deepEqual(installSelection(dir, profile), [])
  await writeFile(path, '[models]\r\nbatch=134427141514563880\r\nids=sam-encoder,sam-decoder\r\n')
  assert.deepEqual(installSelection(dir, profile), ['sam-encoder', 'sam-decoder'])
  assert.deepEqual(installSelection(dir, profile), [])
})
test('native inference validates task kind, pixel count, channel storage, and matte stride', () => {
  const req = { task: 'matte', width: 32, height: 32, rgba: new Uint8ClampedArray(4096), gpu: true }
  assert.ok(validRequest(req))
  for (const invalid of [
    { task: 'url' },
    { width: -1 },
    { height: 0 },
    { width: 33, rgba: new Uint8Array(33 * 128) },
    { rgba: new Uint32Array(1024) },
    { gpu: 'true' },
  ]) {
    assert.equal(validRequest({ ...req, ...invalid }), false)
  }
  assert.ok(validRequest({ ...req, task: 'faces' }))
  assert.ok(validRequest({ ...req, task: 'blemish' }))
})
