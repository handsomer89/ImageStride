const { readFile } = require('node:fs/promises')
const { join } = require('node:path')
const { manifest } = require('./models/manifest.cjs')

const allowed = new Map(
  manifest
    .filter((m) => ['face', 'pose-lite', 'pose-heavy', 'segment'].includes(m.id))
    .map((m) => [m.file, m]),
)
const runtime = new Map([
  ['vision_wasm_internal.js', 'text/javascript'],
  ['vision_wasm_internal.wasm', 'application/wasm'],
])
// A model response is only available once the store verified the exact build.
// Raw ONNX and PTH files stay outside the renderer.
async function visionAsset(name, store) {
  const type = runtime.get(name)
  const model = allowed.get(name)
  if (!type && !model) return new Response(null, { status: 404 })
  try {
    const location = type
      ? join(__dirname, '../node_modules/@mediapipe/tasks-vision/wasm', name)
      : await store.path(model.id)
    const data = await readFile(location)
    if (model && data.length !== model.bytes) throw Error('invalid model')
    return new Response(data, {
      headers: {
        'Content-Type': type ?? 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      },
    })
  } catch {
    return new Response(null, { status: 404 })
  }
}
module.exports = { visionAsset }
