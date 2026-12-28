'use strict'

const { readdir, writeFile } = require('node:fs/promises')
const { join } = require('node:path')
const { modelPlan, standardMemory } = require('../models/recommend.cjs')

// Build the allow-list into the setup and uninstaller. Never trust a list
// picked up from the destination directory. The only variable files belong
// to NSIS, the model selection page or electron-builder's update support.
async function prepareLayout(appOutDir, output) {
  const files = new Set([
    'Uninstall ImageStride.exe',
    'uninstallerIcon.ico',
    'resources\\model-selection.ini',
    'resources\\app-update.yml',
    'resources\\elevate.exe',
  ])
  const folders = new Set()
  async function collect(prefix) {
    for (const entry of await readdir(join(appOutDir, prefix), { withFileTypes: true })) {
      const path = join(prefix, entry.name).replaceAll('/', '\\')
      // Paths below are embedded as NSIS string literals, not globs.
      if (/["$\r\n]/.test(entry.name) || (!entry.isFile() && !entry.isDirectory()))
        throw Error('安装文件名或类型不受支持 ' + path)
      if (entry.isDirectory()) {
        folders.add(path)
        await collect(path)
      } else files.add(path)
    }
  }
  await collect('')
  if (!files.has('ImageStride.exe') || !files.has('resources\\app.asar'))
    throw Error('应用程序文件不完整，停止生成目录清单。')
  // Compile the threshold and displayed download sizes alongside the
  // immutable directory inventory. No model files enter the installer.
  const size = (tier) => (modelPlan(tier).bytes / 1024 ** 2).toFixed(1) + ' MiB'
  const lines = [
    '!define IS_STANDARD_MEMORY ' + standardMemory,
    '!define IS_LIGHT_SIZE "' + size('light') + '"',
    '!define IS_STANDARD_SIZE "' + size('standard') + '"',
  ]
  for (const [type, paths] of [
    ['File', files],
    ['Directory', folders],
  ]) {
    lines.push('!macro ISKnown' + type)
    for (const name of [...paths].sort()) lines.push('  StrCmp $ISPath "' + name + '" known' + type)
    lines.push('!macroend')
  }
  await writeFile(output, '\uFEFF' + lines.join('\r\n') + '\r\n', 'utf8')
}

module.exports = { prepareLayout }
