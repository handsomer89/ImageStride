const path = require('node:path')
const { readFileSync } = require('node:fs')
const { copyFile, writeFile } = require('node:fs/promises')
const { publicPem, validVersion } = require('./desktop/update-manifest.cjs')
const { prepareAgreement } = require('./desktop/installer/agreement.cjs')
const { prepareLayout } = require('./desktop/installer/layout.cjs')
const { prepareExtractor } = require('./desktop/generation/extract.cjs')
const { rawResources } = require('./desktop/raw/target.cjs')
const { Arch } = require('builder-util')
const host = process.platform
const win = host === 'win32', mac = host === 'darwin'
// Explicit distribution opt-in only on an author's native signing machine.
// CI and local test builds never discover or use a signing identity.
const developerID = mac && process.env.IMAGESTRIDE_MAC_DISTRIBUTION === '1'
const raw = rawResources(host, process.arch)
const target = host + '/' + process.arch
const ort = 'node_modules/onnxruntime-node/bin/napi-v6/'
const icon = '.cache/icons/icon.png'
const kind = win ? {} : { imageStrideUpdateKind: mac ? 'dmg' : 'appimage' }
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
  fileAssociations: [{ ext: 'isproject', name: 'ImageStride Project', role: 'Editor' }],
  directories: { output },
  // Explicit build-time trust anchor. No environment or network lookup in the app.
  extraMetadata: { ...kind, imageStrideUpdateKey: keyPath ? publicPem(readFileSync(keyPath, 'utf8')) : null },
  beforePack: async ({ electronPlatformName, arch }) => {
    if (!raw || electronPlatformName !== host || Arch[arch] !== process.arch)
      throw Error('请在对应系统和架构上构建，仅支持 Windows x64、Linux x64 和 macOS arm64')
    if (!mac) require('./desktop/ai/cuda/build.cjs').buildCudaHelper()
    buildRaw()
    await prepareAgreement(__dirname, installerTerms)
  },
  // Matching extraResources are excluded from app.asar. Keep the authoritative
  // originals inside the app and copy the two human-readable files afterwards.
  afterPack: async ({ appOutDir }) => {
    const resources = path.join(appOutDir, mac ? 'ImageStride.app/Contents/Resources' : 'resources')
    checkRaw(path.join(resources, raw.to))
    for (const name of ['USER_AGREEMENT.txt', 'LICENSE'])
      await copyFile(path.join(__dirname, name), path.join(resources, 'licenses', name))
    if (mac && !developerID) {
      // Apple Silicon requires nested Mach-O signatures even for local tests.
      // No certificate, keychain, provisioning profile or notarization service.
      await require('@electron/osx-sign').signAsync({
        app: path.join(appOutDir, 'ImageStride.app'), platform: 'darwin',
        identity: '-', identityValidation: false, preEmbedProvisioningProfile: false,
        preAutoEntitlements: false, hardenedRuntime: false, timestamp: 'none',
        entitlements: path.resolve(__dirname, 'desktop/installer/mac.plist'),
      })
    }
    if (!win) return
    await prepareExtractor(appOutDir)
    await writeFile(path.join(resources, 'ImageStride-edition'), 'portable', 'utf16le')
    await prepareLayout(appOutDir, path.resolve(__dirname, output, 'ImageStride-layout.nsh'))
  },
  electronDist: path.resolve(__dirname, 'node_modules/electron/dist'),
  files: [
    'desktop/**/*',
    'src/i18n/en/models.json',
    'src/i18n/en/platform*.json',
    '!desktop/ai/cuda/{*.cpp,build.cjs,CMakeLists.txt,headers.json}',
    'dist/windows/index.html',
    'dist/windows/modified.cjs',
    '!desktop/installer/**',
    '!**/ImageStride-update-private.pem',
    '!desktop/generation/*.py',
    '!desktop/generation/**/__pycache__/**',
    '!desktop/ai/abpn/{*.py,*.md}',
    ...['darwin', 'linux', 'win32'].filter(os => os !== host).map(os => '!' + ort + os + '/**/*'),
    '!' + ort + host + '/' + (mac ? 'x64' : 'arm64') + '/**/*',
    '!' + ort + '**/libonnxruntime_providers_*',
    '!node_modules/@img/sharp-wasm32/**',
    '!node_modules/sharp/{src,install}/**/*',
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
    raw,
    ...(!mac ? [{
      from: '.cache/vision-helper/' + host + '-' + process.arch, to: 'vision-helper',
      filter: ['imagestride-ort', 'imagestride-ort.exe'],
    }] : []),
    ...(!win ? [
      { from: 'desktop/generation/install_posix.py', to: 'generation/install_posix.py' },
      { from: 'third_party/openmp', to: 'licenses/openmp', filter: mac ? ['LICENSE.llvm'] : ['COPYING3', 'COPYING.RUNTIME'] },
    ] : []),
    ...(host === 'linux' ? [
      { from: icon, to: 'icon.png' },
      { from: 'third_party/appimage', to: 'licenses/appimage' },
    ] : []),
    { from: 'dist/windows/help', to: 'help', filter: ['**/*.{html,css,js,svg,png,jpg,jpeg,webp,woff2}'] },
    { from: 'desktop/generation/qwen_worker.py', to: 'generation/qwen_worker.py' },
    { from: 'third_party/qwen-image', to: 'licenses/qwen-image', filter: ['LICENSE', 'Notice', 'NOTICE.md'] },
    { from: 'third_party/onnxruntime', to: 'licenses/onnxruntime' },
    { from: 'third_party/vision-models', to: 'licenses/vision-models' },
    { from: 'third_party/mediapipe', to: 'licenses/mediapipe-models', filter: ['LICENSE', 'NOTICE.md'] },
    { from: 'node_modules/@mediapipe/tasks-vision', to: 'licenses/mediapipe', filter: ['LICENSE', 'NOTICE'] },
    { from: 'node_modules/sharp', to: 'licenses/sharp', filter: ['LICENSE'] },
    { from: 'node_modules/@img', to: 'licenses/sharp', filter: ['*/{LICENSE,LICENSE.md,README.md,versions.json}', '!sharp-wasm32/**'] },
    { from: 'desktop/raw', to: 'licenses/libraw', filter: ['NOTICE.md', 'LICENSE.*', 'COPYRIGHT'] },
    { from: 'third_party/pico', to: 'licenses/pico', filter: ['LICENSE', 'NOTICE'] },
    { from: '.', to: 'licenses', filter: ['THIRD_PARTY_NOTICES.md'] },
    { from: installerTerms, to: 'licenses/ImageStride-terms.txt' },
  ],
  forceCodeSigning: developerID,
  asar: true,
  asarUnpack: [
    ort + target + '/**',
    'desktop/raw/**',
    'desktop/layer-masters.cjs',
    'desktop/exports.cjs',
    'node_modules/@img/sharp-*/**',
    'node_modules/@colorhythm/libraw-wasm/**',
    'node_modules/typed-cstruct/**',
  ],
  npmRebuild: false,
  electronLanguages: mac ? ['zh_CN', 'zh-CN', 'en', 'en-US'] : ['zh-CN', 'en-US'],
  linux: {
    executableName: 'imagestride', category: 'Graphics', icon,
    target: 'dir', // scripts/appimage.cjs provides the sandbox-preserving launcher.
  },
  mac: {
    category: 'public.app-category.photography',
    target: 'dmg', icon,
    ...(developerID ? { type: 'distribution', notarize: true } : { identity: null }),
    hardenedRuntime: developerID,
    entitlements: 'desktop/installer/mac.plist',
    entitlementsInherit: 'desktop/installer/mac.plist',
    binaries: [
      'Contents/Resources/native-raw/darwin-arm64/imagestride-raw',
      'Contents/Resources/native-raw/darwin-arm64/libomp.dylib',
    ],
    fileAssociations: [{ ext: ['jpg', 'jpeg', 'png', 'webp', 'dng', 'nef', 'arw', 'cr2', 'cr3'], role: 'Viewer' }],
    artifactName: 'ImageStride-' + release + '-mac-arm64.dmg',
  },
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
