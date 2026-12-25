import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { visionAsset } from '../../desktop/vision.cjs'

test('模型只从白名单加载，校验发布权重与 WASM 的类型', async () => {
  for (const name of ['../main.cjs', '/face_landmarker.task', 'constructor', 'vision_wasm_internal.js?x=1'])
    assert.equal((await visionAsset(name)).status, 404)
  for (const [name, hash] of Object.entries({
    'face_landmarker.task': '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff',
    'pose_landmarker_lite.task': '59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a',
  })) {
    const data = await visionAsset(name)
    assert.equal(data.headers.get('content-type'), 'application/octet-stream')
    assert.equal(
      createHash('sha256')
        .update(new Uint8Array(await data.arrayBuffer()))
        .digest('hex'),
      hash,
    )
  }
  const wasm = await visionAsset('vision_wasm_internal.wasm')
  assert.equal(wasm.headers.get('content-type'), 'application/wasm')
  assert.ok(WebAssembly.validate(await wasm.arrayBuffer()))
})
