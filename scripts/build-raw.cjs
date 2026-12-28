'use strict'

const { execFileSync } = require('node:child_process')
const { existsSync } = require('node:fs')
const { availableParallelism } = require('node:os')
const { join, resolve } = require('node:path')

const root = resolve(__dirname, '..')
const windows = process.platform === 'win32'
const mac = process.platform === 'darwin'
const run = (command, ...args) => execFileSync(command, args, { encoding: 'utf8' }).trim()

function localizeOpenMP(directory) {
  const helper = join(directory, target.binary)
  const lib = join(directory, 'libomp.dylib')
  // Homebrew may use an absolute install name. Patch only the copied helper,
  // never the system installation. Re-seal the linked Mach-O for build tests.
  const old = run('otool', '-D', lib).split('\n').at(-1).trim()
  if (!old.endsWith('/libomp.dylib')) throw Error('libomp 安装名称无效')
  if (old !== '@loader_path/libomp.dylib') {
    run('install_name_tool', '-change', old, '@loader_path/libomp.dylib', helper)
    run('install_name_tool', '-id', '@loader_path/libomp.dylib', lib)
    for (const file of [lib, helper]) run('codesign', '--force', '--sign', '-', file)
  }
}
const { rawTarget } = require('../desktop/raw/target.cjs')
const target = rawTarget()

function checkRaw(directory, compareWasm = false) {
  if (!target) throw Error('当前系统尚无原生 RAW 构建')
  for (const lib of target.libraries) {
    if (!existsSync(join(directory, lib))) throw Error('缺少原生 RAW 运行库 ' + lib)
  }
  if (mac) {
    for (const file of [target.binary, ...target.libraries]) {
      if (run('lipo', '-archs', join(directory, file)) !== 'arm64') throw Error('RAW 组件并非 Apple Silicon 原生版本')
    }
    const links = run('otool', '-L', join(directory, target.binary))
    if (!links.includes('@loader_path/libomp.dylib') || links.includes('/opt/homebrew/'))
      throw Error('RAW 仍依赖外部 OpenMP')
  }
  if (process.platform === 'linux' && /libgomp|libomp|not found/.test(run('ldd', join(directory, target.binary))))
    throw Error('Linux RAW 缺少依赖或未静态链接 OpenMP')
  const version = execFileSync(join(directory, target.binary), ['--version'], {
    cwd: directory,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10000,
  }).trim()
  const expected = compareWasm ? '0.22.1-Release' : '0.22.3-Release'
  if (version !== expected) throw Error('LibRaw 版本不匹配 ' + version)
}

function buildRaw(compareWasm = false) {
  if (!target)
    throw Error('不支持此系统或架构的原生 RAW 构建')
  const cache = join(root, '.cache', 'native-raw', compareWasm ? 'compare-wasm' : '')
  const build = join(cache, 'build-' + target.id)
  const out = join(cache, target.id)
  const cmake = (...args) => execFileSync('cmake', args, { cwd: root, stdio: 'inherit', windowsHide: true })
  cmake(
    '-S', 'native/raw', '-B', build,
    '-DCMAKE_BUILD_TYPE=Release', '-DCOMPARE_WASM=' + (compareWasm ? 'ON' : 'OFF'),
    ...(mac ? ['-DCMAKE_OSX_ARCHITECTURES=arm64', '-DOMP_ROOT=' + run('brew', '--prefix', 'libomp')] : []),
    ...(windows ? ['-G', 'Visual Studio 17 2022', '-A', 'x64', '-T', 'v143'] : []),
  )
  cmake('--build', build, '--config', 'Release', '--parallel', String(Math.min(8, availableParallelism())))
  cmake('--install', build, '--config', 'Release', '--prefix', out)
  if (mac) localizeOpenMP(out)
  checkRaw(out, compareWasm)
}

if (require.main === module) {
  const option = process.argv[2]
  if (process.argv.length > 3 || (option && option !== '--compare-wasm'))
    throw Error('用法 npm run build:raw [-- --compare-wasm]')
  buildRaw(option === '--compare-wasm')
}
module.exports = { buildRaw, checkRaw }
