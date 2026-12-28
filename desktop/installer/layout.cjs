'use strict'

const { readdir, writeFile } = require('node:fs/promises')
const { join } = require('node:path')
const { definition } = require('../models/manifest.cjs')
const { modelPlan } = require('../models/recommend.cjs')

// Keep both lists in the same order as the download, including dependencies.
// Short English captions leave room for the actual model names in the wizard.
const captions = {
  face: 'Face',
  yunet: 'Groups',
  'pose-lite': 'Pose',
  'pose-heavy': 'Pose',
  segment: 'Selection',
  matte: 'Matting',
  quick: 'Upscale',
  denoise: 'Denoise',
  detail: 'Upscale',
  smooth: 'Skin tone',
}

function planLabels(tier) {
  const { ids, bytes } = modelPlan(tier)
  const zh = []
  const en = []
  for (const id of ids) {
    const { name, model } = definition(id)
    const network = id === 'smooth' ? 'U-Net' : model
    // These strings become NSIS literals, then Win32 Static control text.
    if (!captions[id] || /["$&\r\n]/.test(name + network)) throw Error('无法生成安装页模型说明 ' + id)
    zh.push(name.split(' · ')[0] + '（' + network + '）')
    en.push(captions[id] + ' (' + network + ')')
  }
  // Two entries per line keep network names intact at common display scales.
  const list = (items, separator) =>
    items.map((text, i) => (i && i % 2 === 0 ? '$\\r$\\n' : '') + text).join(separator)
  const prefix = '!define IS_' + tier.toUpperCase()
  return [
    prefix + '_SIZE "' + (bytes / 1024 ** 2).toFixed(1) + ' MiB"',
    prefix + '_COUNT ' + ids.length,
    prefix + '_MODELS_ZH "' + list(zh, '、') + '"',
    prefix + '_MODELS_EN "' + list(en, ', ') + '"',
  ]
}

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
  // The installer embeds only descriptions. No model files enter the package.
  const lines = [...planLabels('light'), ...planLabels('standard')]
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
