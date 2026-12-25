const path = require('node:path')
require('electron') // Ensure the matching binary is installed for both CLI and packaging.
module.exports = {
  appId: 'com.imagestride.studio',
  productName: 'ImageStride',
  directories: { output: 'release' },
  electronDist: path.resolve(__dirname, 'node_modules/electron/dist'),
  files: [
    'desktop/**/*',
    'dist/index.html',
    'LICENSE',
    'THIRD_PARTY_NOTICES.md',
    'third_party/pico/{LICENSE,NOTICE}',
    'package.json',
  ],
  extraResources: [
    { from: 'desktop/raw', to: 'licenses/libraw', filter: ['NOTICE.md', 'LICENSE.*', 'COPYRIGHT'] },
    { from: 'third_party/pico', to: 'licenses/pico', filter: ['LICENSE', 'NOTICE'] },
    { from: '.', to: 'licenses', filter: ['LICENSE', 'THIRD_PARTY_NOTICES.md'] },
  ],
  asar: true,
  asarUnpack: ['desktop/raw/**', 'node_modules/@colorhythm/libraw-wasm/**', 'node_modules/typed-cstruct/**'],
  npmRebuild: false,
  electronLanguages: ['zh-CN', 'en-US'],
  win: {
    icon: 'desktop/icon.ico',
    target: 'nsis',
    artifactName: 'ImageStride-${version}-win-${arch}-setup.${ext}',
  },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    perMachine: false,
    allowElevation: false,
    deleteAppDataOnUninstall: false,
    runAfterFinish: false,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    installerLanguages: ['zh_CN', 'en_US'],
    language: '2052',
  },
}
