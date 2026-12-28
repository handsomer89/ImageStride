const path = require('node:path')
const { readFileSync } = require('node:fs')
const { copyFile, writeFile } = require('node:fs/promises')
const { publicPem, validVersion } = require('./desktop/update-manifest.cjs')
const { prepareAgreement } = require('./desktop/installer/agreement.cjs')
const { prepareLayout } = require('./desktop/installer/layout.cjs')
const { prepareExtractor } = require('./desktop/generation/extract.cjs')
const { rawResources } = require('./desktop/raw/target.cjs')
const winRaw = rawResources('win32', 'x64')
const { buildRaw, checkRaw } = require('./scripts/build-raw.cjs')
const { version: release } = require('./package.json')
if (!validVersion(release)) throw Error('正式版版本号需要主版本、次版本和修订号')
const keyPath = process.env.IMAGESTRIDE_UPDATE_PUBLIC_KEY
const output = 'release/' + release
const installerTerms = path.resolve(__dirname, output, 'ImageStride-terms.txt')
require('electron') // Ensure the matching binary is installed for both CLI and packaging.
module.exports = {
  appId: 'com.imagestride.studio',
  productName: 'ImageStride',
  directories: { output },
  // Explicit build-time trust anchor. No environment or network lookup in the app.
  extraMetadata: { imageStrideUpdateKey: keyPath ? publicPem(readFileSync(keyPath, 'utf8')) : null },
  beforePack: async () => {
    if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Windows 原生 RAW 需在 Windows x64 上构建')
    buildRaw()
    await prepareAgreement(__dirname, installerTerms)
  },
  // Matching extraResources are excluded from app.asar. Keep the authoritative
  // originals inside the app and copy the two human-readable files afterwards.
  afterPack: async ({ appOutDir }) => {
    checkRaw(path.join(appOutDir, 'resources', winRaw.to))
    await prepareExtractor(appOutDir)
    for (const name of ['USER_AGREEMENT.txt', 'LICENSE'])
      await copyFile(path.join(__dirname, name), path.join(appOutDir, 'resources', 'licenses', name))
    await writeFile(path.join(appOutDir, 'resources', 'ImageStride-edition'), 'portable', 'utf16le')
    await prepareLayout(appOutDir, path.resolve(__dirname, output, 'ImageStride-layout.nsh'))
  },
  electronDist: path.resolve(__dirname, 'node_modules/electron/dist'),
  files: [
    'desktop/**/*',
    'src/i18n/en/models.json',
    'dist/windows/index.html',
    '!desktop/installer/**',
    '!**/ImageStride-update-private.pem',
    '!desktop/generation/*.py',
    '!desktop/generation/**/__pycache__/**',
    '!desktop/ai/abpn/{*.py,*.md}',
    '!node_modules/onnxruntime-node/bin/napi-v6/{darwin,linux}/**/*',
    '!node_modules/onnxruntime-node/bin/napi-v6/win32/arm64/**/*',
    '!node_modules/onnxruntime-node/{script,lib}/**/*',
    '!node_modules/onnxruntime-node/bin/**/dxcompiler.dll',
    '!node_modules/@mediapipe/tasks-vision/wasm/{mask_tracker_*,vision_wasm_module_*}',
    'LICENSE',
    'USER_AGREEMENT.txt',
    'THIRD_PARTY_NOTICES.md',
    'third_party/pico/{LICENSE,NOTICE}',
    'package.json',
  ],
  extraResources: [
    winRaw,
    { from: 'public/help', to: 'help', filter: ['**/*.{html,css,js,svg,png,jpg,jpeg,webp,woff2}'] },
    { from: 'desktop/generation/qwen_worker.py', to: 'generation/qwen_worker.py' },
    { from: 'third_party/qwen-image', to: 'licenses/qwen-image', filter: ['LICENSE', 'Notice', 'NOTICE.md'] },
    { from: 'third_party/onnxruntime', to: 'licenses/onnxruntime' },
    { from: 'third_party/vision-models', to: 'licenses/vision-models' },
    { from: 'third_party/mediapipe', to: 'licenses/mediapipe-models', filter: ['LICENSE', 'NOTICE.md'] },
    { from: 'node_modules/@mediapipe/tasks-vision', to: 'licenses/mediapipe', filter: ['LICENSE', 'NOTICE'] },
    { from: 'desktop/raw', to: 'licenses/libraw', filter: ['NOTICE.md', 'LICENSE.*', 'COPYRIGHT'] },
    { from: 'third_party/pico', to: 'licenses/pico', filter: ['LICENSE', 'NOTICE'] },
    { from: '.', to: 'licenses', filter: ['THIRD_PARTY_NOTICES.md'] },
    { from: installerTerms, to: 'licenses/ImageStride-terms.txt' },
  ],
  asar: true,
  asarUnpack: [
    'node_modules/onnxruntime-node/bin/napi-v6/win32/x64/**',
    'desktop/raw/**',
    'desktop/layer-masters.cjs',
    'desktop/exports.cjs',
    'node_modules/@colorhythm/libraw-wasm/**',
    'node_modules/typed-cstruct/**',
  ],
  npmRebuild: false,
  electronLanguages: ['zh-CN', 'en-US'],
  win: {
    icon: 'desktop/icon.ico',
    target: 'nsis',
    artifactName: 'ImageStride-' + release + '-win-${arch}-setup.${ext}',
  },
  nsis: {
    include: 'desktop/installer/models.nsh',
    license: installerTerms,
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    perMachine: false,
    allowElevation: false,
    deleteAppDataOnUninstall: false,
    runAfterFinish: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    installerLanguages: ['zh_CN', 'en_US'],
    language: '2052',
  },
}
