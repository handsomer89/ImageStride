'use strict'

const { execFileSync } = require('node:child_process')
const { existsSync } = require('node:fs')
const { availableParallelism } = require('node:os')
const { join, resolve } = require('node:path')

const root = resolve(__dirname, '..')
const windows = process.platform === 'win32'
const binary = windows ? 'imagestride-raw.exe' : 'imagestride-raw'
const target = process.platform + '-' + process.arch

function checkRaw(directory, compareWasm = false) {
  if (windows && !existsSync(join(directory, 'vcomp140.dll'))) throw Error('缺少原生 RAW 解码器的 OpenMP 运行库')
  const version = execFileSync(join(directory, binary), ['--version'], {
    cwd: directory,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10000,
  }).trim()
  const expected = compareWasm ? '0.22.1-Release' : '0.22.3-Release'
  if (version !== expected) throw Error('LibRaw 版本不匹配 ' + version)
}

function buildRaw(compareWasm = false) {
  if (process.arch !== 'x64' || (!windows && process.platform !== 'linux'))
    throw Error('原生 RAW 目前仅提供 Windows x64 构建和 Linux x64 开发测试')
  const cache = join(root, '.cache', 'native-raw', compareWasm ? 'compare-wasm' : '')
  const build = join(cache, 'build-' + target)
  const out = join(cache, target)
  const cmake = (...args) => execFileSync('cmake', args, { cwd: root, stdio: 'inherit', windowsHide: true })
  cmake(
    '-S', 'native/raw', '-B', build,
    '-DCMAKE_BUILD_TYPE=Release', '-DCOMPARE_WASM=' + (compareWasm ? 'ON' : 'OFF'),
    ...(windows ? ['-G', 'Visual Studio 17 2022', '-A', 'x64', '-T', 'v143'] : []),
  )
  cmake('--build', build, '--config', 'Release', '--parallel', String(Math.min(8, availableParallelism())))
  cmake('--install', build, '--config', 'Release', '--prefix', out)
  checkRaw(out, compareWasm)
}

if (require.main === module) {
  const option = process.argv[2]
  if (process.argv.length > 3 || (option && option !== '--compare-wasm'))
    throw Error('用法 npm run build:raw [-- --compare-wasm]')
  buildRaw(option === '--compare-wasm')
}
module.exports = { buildRaw, checkRaw }
