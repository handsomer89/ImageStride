// Check the shipped program independently of the model download cache.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, open, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { extractFile, listPackage } from '@electron/asar'
import { manifest } from '../../desktop/models/manifest.cjs'
import { installerText } from '../../desktop/installer/agreement.cjs'
import { checkExtractor } from '../../desktop/generation/extract.cjs'
import { checkRaw } from '../../scripts/build-raw.cjs'
import { helpIndex } from '../../scripts/help-version.mjs'
import { makeDng } from '../fixtures/dng.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
assert.match(version, /^\d+\.\d+\.\d+$/)
const dir = process.argv[2] ? resolve(process.argv[2]) : join(root, 'release', version, 'win-unpacked')
const resources = join(dir, 'resources')
const asar = join(resources, 'app.asar')
const files = listPackage(asar).map((f) => f.replaceAll('\\', '/').replace(/^\//, ''))
for (const file of [
  'desktop/models/recommend.cjs',
  'desktop/ai/providers.cjs',
  'desktop/ai/selection.cjs',
  'desktop/ai/sample-cache.cjs',
  'desktop/updates.cjs',
  'desktop/update-portable-helper.cjs',
  'desktop/locales/en-US.json',
  'desktop/agreement/en-US.json',
  'src/i18n/en/models.json',
]) {
  assert.ok(files.includes(file), file)
  assert.deepEqual(extractFile(asar, normalize(file)), await readFile(join(root, file)), file)
}
assert.equal(await readFile(join(resources, 'ImageStride-edition'), 'utf16le'), 'portable')
const installed = (await readdir(dir, { recursive: true })).map((f) => f.replaceAll('\\', '/'))
const forbidden = /\.(onnx|task|pt|pth|pth\.tar|safetensors|tflite|ckpt)$/i
const names = new Set(manifest.map((m) => m.file))
for (const f of [...installed, ...files]) {
  assert.doesNotMatch(f, /^(?:resources\/(?:app\.asar\.unpacked\/)?)?tests(?:\/|$)/i)
  assert.ok(!forbidden.test(f) && !names.has(f.split('/').at(-1)) && !f.endsWith('facefinder.bin'), f)
  assert.ok(!/(?:^|\/)(?:\.local|\.git|test-results|playwright-report)(?:\/|$)/.test(f), f)
}
const binary = files.filter((f) => /onnxruntime-node.*\.(dll|node|dylib|so.*)$/i.test(f))
assert.ok(binary.some((f) => f.endsWith('DirectML.dll')))
assert.ok(binary.some((f) => f.endsWith('onnxruntime.dll')))
assert.ok(binary.some((f) => f.endsWith('onnxruntime_binding.node')))
assert.ok(binary.every((f) => f.includes('/win32/x64/')))
const editor = extractFile(asar, join('dist', 'windows', 'index.html')).toString('utf8')
for (const script of ['layer-masters.cjs', 'exports.cjs']) {
  const unpacked = await readFile(join(resources, 'app.asar.unpacked', 'desktop', script))
  assert.ok(
    unpacked.equals(await readFile(join(root, 'desktop', script))),
    script + ' 原尺寸资源读写组件缺失或过期',
  )
}
const pico = await readFile(join(root, 'third_party', 'pico', 'facefinder.bin'))
assert.ok(!editor.includes(pico.toString('base64').slice(0, 160)), '网页原型的 pico 权重意外嵌入 Windows 版')
for (const path of [
  'LICENSE.electron.txt',
  'LICENSES.chromium.html',
  'resources/licenses/7zip/COPYING',
  'resources/licenses/7zip/LICENSE.txt',
]) {
  assert.ok((await stat(join(dir, path))).size > 0, path)
}
async function checkLicenses(folder, source, names) {
  for (const name of names) {
    const original = await readFile(join(root, source, name))
    assert.ok(original.length > 0, name)
    assert.deepEqual(await readFile(join(resources, 'licenses', folder, name)), original, join(folder, name))
  }
}
await checkLicenses('', '', ['THIRD_PARTY_NOTICES.md'])
await checkLicenses('libraw', 'desktop/raw', [
  'NOTICE.md',
  'COPYRIGHT',
  'LICENSE.binding',
  'LICENSE.CDDL',
  'LICENSE.typed-cstruct',
])
assert.deepEqual(await readdir(join(resources, 'native-raw')), ['win32-x64'])
const rawDir = join(resources, 'native-raw', 'win32-x64')
const rawFiles = ['imagestride-raw.exe', 'vcomp140.dll']
assert.deepEqual((await readdir(rawDir)).sort(), rawFiles)
for (const name of rawFiles) {
  const pe = await readFile(join(rawDir, name))
  const header = pe.readUInt32LE(0x3c)
  assert.equal(pe.readUInt32LE(header), 0x4550, name)
  assert.equal(pe.readUInt16LE(header + 4), 0x8664, name + ' x64')
}
checkRaw(rawDir)
// Exercise the shipped helper directly so WASM fallback cannot mask a broken
// OpenMP runtime or failure to inherit a seekable, read-only file on Windows.
const rawTest = await mkdtemp(join(tmpdir(), 'imagestride-raw-'))
try {
  const sample = join(rawTest, '原生 竖拍.dng')
  await writeFile(sample, makeDng(6))
  const source = await open(sample, 'r')
  try {
    const output = execFileSync(join(rawDir, 'imagestride-raw.exe'), ['p', '0', '0', '4'], {
      stdio: [source.fd, 'pipe', 'pipe'],
      windowsHide: true,
      timeout: 10000,
    })
    assert.equal(output.toString('ascii', 0, 5), 'ISR1p')
    assert.equal(output.readUInt32LE(8), 0x1603)
    assert.equal(output.readUInt32LE(12), 4)
    assert.equal(output.readUInt32LE(16), 80)
    assert.equal(output.readUInt32LE(20), 120)
    assert.equal(output.readUInt32LE(24), 3)
    assert.equal(output.readUInt32LE(28), 8)
    assert.equal(output.length, 192 + 80 * 120 * 3)
  } finally {
    await source.close()
  }
} finally {
  await rm(rawTest, { recursive: true, force: true })
}
await checkLicenses('sharp', 'node_modules/sharp', ['LICENSE'])
await checkLicenses('sharp/sharp-win32-x64', 'node_modules/@img/sharp-win32-x64', ['LICENSE', 'README.md', 'versions.json'])
await checkLicenses('pico', 'third_party/pico', ['NOTICE', 'LICENSE'])
await checkLicenses('mediapipe', 'node_modules/@mediapipe/tasks-vision', ['NOTICE', 'LICENSE'])
await checkLicenses('mediapipe-models', 'third_party/mediapipe', ['NOTICE.md', 'LICENSE'])
await checkLicenses('onnxruntime', 'third_party/onnxruntime', [
  'NOTICE.md',
  'LICENSE',
  'ThirdPartyNotices.txt',
  'NPM-ThirdPartyNotices.txt',
  'DirectML-LICENSE.txt',
  'DirectML-ThirdPartyNotices.txt',
  'DXC-Notices.txt',
])
await checkLicenses('vision-models', 'third_party/vision-models', [
  'NOTICE.md',
  'LICENSE.yunet',
  'LICENSE.birefnet',
  'LICENSE.realesrgan',
  'LICENSE.quicksrnet',
  'LICENSE.nafnet',
  'LICENSE.drunet',
  'LICENSE.apache',
])
await checkLicenses('qwen-image', 'third_party/qwen-image', ['NOTICE.md', 'Notice', 'LICENSE'])
assert.ok(!files.some((path) => /\.(py|pyc|gguf|safetensors)$/i.test(path)))
assert.deepEqual(
  await readFile(join(resources, 'generation', 'qwen_worker.py')),
  await readFile(join(root, 'desktop', 'generation', 'qwen_worker.py')),
)
assert.ok(files.includes('desktop/generation/service.cjs'))
assert.ok(files.includes('desktop/generation/engine-catalog.cjs'))
assert.deepEqual(extractFile(asar, join('desktop', 'hub-endpoint.json')), await readFile('desktop/hub-endpoint.json'))
for (const name of [
  'hub.cjs',
  'hub-index.mjs',
  'hub-sources.cjs',
  'hub-transport.cjs',
  'hub-stats.cjs',
  'ai/biref.cjs',
]) {
  assert.ok(files.includes('desktop/' + name), name)
}
const help = await readdir(join(root, 'public', 'help'), { recursive: true })
assert.ok(help.includes('index.html') && help.some((f) => f.endsWith('.js')))
for (const file of help) {
  const source = join(root, 'public', 'help', file)
  if ((await stat(source)).isFile()) {
    const expected = file === 'index.html' ? Buffer.from(helpIndex(version, root)) : await readFile(source)
    assert.deepEqual(await readFile(join(resources, 'help', file)), expected, file)
  }
}
assert.ok(files.includes('desktop/generation/runtime.cjs'))
assert.ok(files.includes('desktop/ai/dxgi.ps1'))
assert.ok(files.includes('desktop/ai/adapters.cjs'))
await checkExtractor(join(resources, 'generation', '7za.exe'))
assert.ok(files.includes('desktop/generation/weights/service.cjs'))
for (const name of ['LICENSE', 'USER_AGREEMENT.txt']) {
  const original = await readFile(join(root, name))
  assert.deepEqual(extractFile(asar, name), original)
  assert.deepEqual(await readFile(join(resources, 'licenses', name)), original)
}
for (const name of ['agreement.cjs', 'agreement/index.html', 'agreement/gate.js', 'agreement/style.css'])
  assert.ok(files.includes('desktop/' + name), name)
assert.equal(
  await readFile(join(resources, 'licenses', 'ImageStride-terms.txt'), 'utf8'),
  installerText(root),
)
assert.equal(JSON.parse(extractFile(asar, 'package.json').toString()).license, 'CC-BY-NC-SA-4.0')
assert.equal(JSON.parse(extractFile(asar, 'package.json').toString()).version, version)
console.log('Windows ' + version + ' · 已验证不含模型权重、DirectML 与 CPU 运行库、千问适配脚本、许可和版本')
