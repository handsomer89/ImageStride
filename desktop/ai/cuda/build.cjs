'use strict'
// Build hosts fetch headers only. No GPU, CUDA toolkit or ORT binary needed.
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { version } = require('./assets.json')

function buildCudaHelper() {
  const win = process.platform === 'win32'
  if (process.arch !== 'x64' || (!win && process.platform !== 'linux')) return
  const root = path.resolve(__dirname, '../../../.cache/vision-helper')
  const include = path.join(root, 'include')
  const output = path.join(root, process.platform + '-x64')
  const helper = path.join(output, win ? 'imagestride-ort.exe' : 'imagestride-ort')
  fs.mkdirSync(include, { recursive: true })
  fs.mkdirSync(output, { recursive: true })
  for (const [file, hash] of Object.entries(require('./headers.json'))) {
    const dest = path.join(include, file)
    const matches = (bytes) => createHash('sha256').update(bytes).digest('hex') === hash
    if (fs.existsSync(dest) && matches(fs.readFileSync(dest))) continue
    const url = 'https://raw.githubusercontent.com/microsoft/onnxruntime/v' + version +
      '/include/onnxruntime/core/session/' + file
    const bytes = execFileSync(win ? 'curl.exe' : 'curl', ['-q', '-fsS', '--proto', '=https',
      '--retry', '2', '--max-time', '60', url])
    if (!matches(bytes)) throw Error('Unexpected ONNX Runtime header digest for ' + file)
    fs.writeFileSync(dest, bytes)
  }
  const run = (exe, args) => execFileSync(exe, args, { stdio: 'inherit' })
  if (win) {
    const build = path.join(root, 'build')
    run('cmake', ['-S', __dirname, '-B', build, '-G', 'Visual Studio 17 2022', '-A', 'x64',
      '-DORT_INCLUDE=' + include, '-DCMAKE_RUNTIME_OUTPUT_DIRECTORY_RELEASE=' + output])
    run('cmake', ['--build', build, '--config', 'Release'])
  } else {
    run('g++', ['-std=c++17', '-O2', '-I', include, path.join(__dirname, 'helper.cpp'),
      '-ldl', '-pthread', '-o', helper])
  }
  return helper
}

if (require.main === module) buildCudaHelper()
module.exports = { buildCudaHelper }
