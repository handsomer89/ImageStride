const { readFile } = require('node:fs/promises')
const { join } = require('node:path')

// Never use a request path as a filesystem path. Only the packaged WASM loader
// has a script MIME type. All model bytes stay on this origin.
const wasm = '../node_modules/@mediapipe/tasks-vision/wasm'
const models = '../third_party/mediapipe'
const assets = new Map([
  ['vision_wasm_internal.js', [wasm, 'text/javascript']],
  ['vision_wasm_internal.wasm', [wasm, 'application/wasm']],
  ['face_landmarker.task', [models, 'application/octet-stream']],
  ['pose_landmarker_lite.task', [models, 'application/octet-stream']],
])
async function visionAsset(name) {
  const entry = assets.get(name)
  if (entry) {
    try {
      const bytes = await readFile(join(__dirname, entry[0], name))
      return new Response(bytes, {
        headers: { 'Content-Type': entry[1], 'X-Content-Type-Options': 'nosniff' },
      })
    } catch {}
  }
  return new Response(null, { status: 404 })
}
module.exports = { visionAsset }
