import test from 'node:test'
import assert from 'node:assert/strict'
import { visionAsset } from '../../desktop/vision.cjs'
import { manifest, resolveIds } from '../../desktop/models/manifest.cjs'
import { installSelection } from '../../desktop/models/selection.cjs'
import { validRequest } from '../../desktop/ai/client.cjs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises'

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
    'face_detection_yunet_2023mar.onnx',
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
    assert.match(m.file, /^[a-z0-9_-]+\.(task|tflite|pth|pth\.tar|pt|onnx)$/)
    assert.ok(
      ['www.modelscope.cn', 'hf-mirror.com', 'gh-proxy.com'].includes(new URL(m.sources[0].url).hostname),
    )
    for (const s of m.sources) assert.equal(new URL(s.url).protocol, 'https:')
  }
  assert.deepEqual(resolveIds(['abpn', 'yunet']), ['face', 'abpn', 'yunet'])
  assert.throws(() => resolveIds(['https://example.com/model']))
  assert.throws(() => resolveIds(['__proto__']))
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
