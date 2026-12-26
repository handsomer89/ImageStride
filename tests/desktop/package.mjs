// Check the shipped program independently of the model download cache.
import assert from 'node:assert/strict'
import { readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { extractFile, listPackage } from '@electron/asar'
import { manifest } from '../../desktop/models/manifest.cjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const dir = join(root, 'release', version, 'win-unpacked')
const resources = join(dir, 'resources')
const asar = join(resources, 'app.asar')
const files = listPackage(asar).map((f) => f.replaceAll('\\', '/').replace(/^\//, ''))
const installed = (await readdir(dir, { recursive: true })).map((f) => f.replaceAll('\\', '/'))
const forbidden = /\.(onnx|task|pt|pth|pth\.tar|safetensors|tflite|ckpt)$/i
const names = new Set(manifest.map((m) => m.file))
for (const f of [...installed, ...files]) {
  assert.ok(!forbidden.test(f) && !names.has(f.split('/').at(-1)) && !f.endsWith('facefinder.bin'), f)
  assert.ok(!/(?:^|\/)(?:\.local|\.git|test-results|playwright-report)(?:\/|$)/.test(f), f)
}
const binary = files.filter((f) => /onnxruntime-node.*\.(dll|node|dylib|so.*)$/i.test(f))
assert.ok(binary.some((f) => f.endsWith('DirectML.dll')))
assert.ok(binary.some((f) => f.endsWith('onnxruntime.dll')))
assert.ok(binary.some((f) => f.endsWith('onnxruntime_binding.node')))
assert.ok(binary.every((f) => f.includes('/win32/x64/')))
const editor = extractFile(asar, join('dist', 'windows', 'index.html')).toString('utf8')
const pico = await readFile(join(root, 'third_party', 'pico', 'facefinder.bin'))
assert.ok(!editor.includes(pico.toString('base64').slice(0, 160)), '网页原型的 pico 权重意外嵌入 Windows 版')
for (const path of [
  'THIRD_PARTY_NOTICES.md',
  'LICENSE',
  'onnxruntime/NOTICE.md',
  'onnxruntime/LICENSE',
  'onnxruntime/DirectML-LICENSE.txt',
  'mediapipe-models/NOTICE.md',
  'mediapipe-models/LICENSE',
  'vision-models/NOTICE.md',
  'vision-models/LICENSE.yunet',
  'vision-models/LICENSE.realesrgan',
  'vision-models/LICENSE.quicksrnet',
  'vision-models/LICENSE.nafnet',
  'vision-models/LICENSE.drunet',
  'vision-models/LICENSE.apache',
]) {
  const { size } = await stat(join(resources, 'licenses', path))
  assert.ok(size > 0, path)
}
assert.equal(JSON.parse(extractFile(asar, 'package.json').toString()).version, version)
console.log('Windows ' + version + ' · 已验证 0 个内置视觉模型、DirectML 与 CPU 运行库、许可和版本')
