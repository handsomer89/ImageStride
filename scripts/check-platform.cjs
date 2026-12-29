'use strict'
// Verify the native build on its intended OS before producing release inputs.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { hash } = require('node:crypto')
const { listPackage, extractFile, statFile } = require('@electron/asar')
const { rawTarget } = require('../desktop/raw/target.cjs')
const { checkRaw } = require('./build-raw.cjs')
const { version } = require('../package.json')
const { helpIndex } = require('./help-version.mjs')
const { execFileSync } = require('node:child_process')

const mac = process.platform === 'darwin'
const win = process.platform === 'win32'
const root = path.resolve(__dirname, '..')
const target = rawTarget()
assert.ok(target)
const folder = mac ? 'mac-arm64/ImageStride.app/Contents' : win ? 'win-unpacked' : 'linux-unpacked'
const app = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'release', version, folder)
const resources = path.join(app, mac ? 'Resources' : 'resources')
const archive = path.join(resources, 'app.asar')
const meta = JSON.parse(extractFile(archive, 'package.json').toString())
assert.equal(meta.version, version)
assert.equal(fs.readFileSync(path.join(resources, 'help/index.html'), 'utf8'), helpIndex(meta.version, root),
  '随包离线帮助与应用版本或帮助模板不一致，请重新构建')
assert.equal(meta.imageStrideUpdateKind, mac ? 'dmg' : win ? undefined : 'appimage')
if (win) assert.equal(fs.readFileSync(path.join(resources, 'ImageStride-edition'), 'utf16le'), 'portable')
else assert.ok(!fs.existsSync(path.join(resources, 'ImageStride-edition')))
const members = listPackage(archive).map(name => name.replaceAll('\\', '/').replace(/^\//, ''))
// Catch stale offsets if inputs changed during packing, not just missing
// paths. Unpacked native components are signed separately on macOS.
for (const name of members) {
  const entry = statFile(archive, path.normalize(name), false)
  if (entry.files || entry.link || entry.unpacked) continue
  assert.equal(entry.integrity?.algorithm, 'SHA256', name)
  assert.equal(hash('sha256', extractFile(archive, path.normalize(name))), entry.integrity.hash, name)
}
const disk = fs.readdirSync(resources, { recursive: true })
for (const name of [...members, ...disk]) {
  assert.doesNotMatch(name, /^(?:app\.asar\.unpacked[\\/])?tests(?:[\\/]|$)/i)
  assert.doesNotMatch(name, /\.(?:onnx|task|gguf|safetensors|tflite|ckpt|pth|pt|pem|p12|pfx|nef|dng|sqlite3?|whl|pyc)$|facefinder\.bin|onnxruntime_providers_|(?:^|[\\/])(?:\.git|\.cache|\.local|__pycache__)[\\/]/i)
}
for (const name of ['dist/windows/index.html', 'desktop/main.cjs', 'desktop/preload.cjs',
  'desktop/raw/decode.cjs', 'desktop/ai/providers.cjs', 'desktop/generation/runtime-lock.json',
  'src/i18n/en/platformUpdates.json', 'src/i18n/en/platformAI.json', 'src/i18n/en/platformGeneration.json']) {
  assert.ok(members.includes(name), name)
  assert.ok(extractFile(archive, path.normalize(name)).equals(fs.readFileSync(path.join(root, name))), name)
}
for (const name of ['help/index.html', 'licenses/LICENSE', 'licenses/THIRD_PARTY_NOTICES.md',
  'licenses/USER_AGREEMENT.txt', 'generation/qwen_worker.py',
  ...(!win ? ['generation/install_posix.py', mac ? 'licenses/openmp/LICENSE.llvm' : 'licenses/openmp/COPYING.RUNTIME'] : []),
  'app.asar.unpacked/node_modules/@colorhythm/libraw-wasm/dist/libraw.wasm',
  'app.asar.unpacked/desktop/raw/decode.cjs']) {
  assert.ok(fs.statSync(path.join(resources, name)).size > 0, name)
}
function binary(file, executable = false) {
  if (executable) fs.accessSync(file, fs.constants.X_OK)
  const bytes = Buffer.alloc(4096)
  const fd = fs.openSync(file, 'r')
  try { fs.readSync(fd, bytes) } finally { fs.closeSync(fd) }
  if (mac) {
    const arch = execFileSync('lipo', ['-archs', file], {encoding:'utf8'}).trim()
    assert.equal(arch, 'arm64', file)
  } else if (win) {
    const pe = bytes.readUInt32LE(60)
    assert.equal(bytes.readUInt32LE(pe), 0x4550, file)
    assert.equal(bytes.readUInt16LE(pe + 4), 0x8664, file)
  } else {
    assert.equal(bytes.readUInt32BE(), 0x7f454c46, file)
    assert.equal(bytes[4], 2, file)
    assert.equal(bytes.readUInt16LE(18), 62, file)
  }
}
binary(path.join(app, mac ? 'MacOS/ImageStride' : win ? 'ImageStride.exe' : 'imagestride'), true)
const raw = path.join(resources, 'native-raw', target.id)
checkRaw(raw)
binary(path.join(raw, target.binary), true)
for (const lib of target.libraries) binary(path.join(raw, lib))
if (!mac) binary(path.join(resources, 'vision-helper', win ? 'imagestride-ort.exe' : 'imagestride-ort'), true)
const ort = 'node_modules/onnxruntime-node/bin/napi-v6/'
const prefix = ort + process.platform + '/' + process.arch + '/'
const modules = members.filter(f => f.startsWith(ort) && /\.(dll|node|so.*|dylib)$/i.test(f))
for (const file of ['onnxruntime_binding.node', ...(win ? ['DirectML.dll','onnxruntime.dll'] :
    mac ? ['libonnxruntime.1.dylib'] : ['libonnxruntime.so.1'])]) assert.ok(modules.includes(prefix + file), file)
for (const file of modules) {
  assert.ok(file.startsWith(prefix), file)
  binary(path.join(resources, 'app.asar.unpacked', file))
}
console.log(target.id, version, '资源与架构检查通过', modules.map(f => path.basename(f)))
