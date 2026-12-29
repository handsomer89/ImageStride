// Run the inventory check before creating portable assets. Only the unpacked
// Windows application enters the ZIP. User data, models and the video stay out.
const assert = require('node:assert/strict')
const { extractFile } = require('@electron/asar')
const { assetName, digest, publicPem } = require('../desktop/update-manifest.cjs')
const { packageKind } = require('../desktop/updates.cjs')
const { inventory, describe } = require('../desktop/update-portable-helper.cjs')
const { lstat, readFile, readdir, rename, rm, writeFile } = require('node:fs/promises')
const { join, resolve } = require('node:path')
const { execFileSync } = require('node:child_process')
const { version } = require('../package.json')

async function main() {
  assert.equal(process.platform, 'win32')
  assert.match(version, /^\d+\.\d+\.\d+$/)
  const root = resolve(__dirname, '..')
  const folder = join(root, 'release', version)
  const app = join(folder, 'win-unpacked')
  const setup = assetName(version, 'setup')
  const portable = assetName(version, 'portable')
  const tmp = join(folder, portable + '.' + process.pid + '.tmp')
  for (const path of [join(root, 'release'), folder, app]) assert.ok((await lstat(path)).isDirectory(), path)
  assert.ok((await lstat(join(folder, setup))).isFile(), '先运行 npm run build:win -- --publish never')
  for (const path of await readdir(app, { recursive: true, withFileTypes: true })) {
    assert.ok(path.isFile() || path.isDirectory(), '应用目录不能含链接')
    assert.doesNotMatch(
      path.name,
      /\.(?:7z|pem|pfx|p12|onnx|gguf|safetensors|ckpt|mp4|mkv|sqlite3?|nef|dng|cr[23]|isflow|islook)$/i,
    )
  }
  execFileSync(process.execPath, [join(root, 'tests', 'desktop', 'package.mjs')], {
    cwd: root,
    windowsHide: true,
    stdio: 'inherit',
  })
  const resources = join(app, 'resources')
  assert.equal(packageKind(resources), 'portable')
  const metadata = JSON.parse(extractFile(join(resources, 'app.asar'), 'package.json').toString())
  const keyPath = process.env.IMAGESTRIDE_UPDATE_PUBLIC_KEY
  const key = keyPath ? publicPem(await readFile(keyPath, 'utf8')) : null
  assert.equal(metadata.imageStrideUpdateKey ?? null, key, '打包后的更新公钥与构建配置不符')
  // Keep the archive flat for the shipped 1.1.0 updater. The first launch
  // nests this verified package under app before creating resource folders.
  // Only the final portable ZIP receives the inventory. NSIS has already
  // built its own immutable directory guard and does not consume this file.
  await writeFile(join(app, inventory), await describe(app, version))
  const run = (...args) =>
    execFileSync(join(app, 'resources', 'generation', '7za.exe'), args, {
      cwd: app,
      windowsHide: true,
      stdio: 'inherit',
    })
  // Reserve this temporary path; 7-Zip must never append to a prior archive.
  assert.equal(
    await lstat(tmp).catch((err) => {
      if (err.code !== 'ENOENT') throw err
      return null
    }),
    null,
  )
  try {
    run('a', '-tzip', '-mm=Deflate', '-mcu=on', '-mx=5', '-mmt=4', '-bsp0', '-bb0', tmp, '.\\*')
    run('t', '-bsp0', '-bb0', tmp)
    await rename(tmp, join(folder, portable))
  } finally {
    await rm(tmp, { force: true })
  }
  const lines = []
  for (const file of [setup, portable]) lines.push((await digest(join(folder, file))).sha256 + '  ' + file)
  await writeFile(join(folder, 'SHA256SUMS.txt'), lines.join('\n') + '\n')
  // Offline signing checks that the build used the expected key. An empty
  // file explicitly invalidates any sidecar left from a previous signed build.
  await writeFile(join(folder, 'ImageStride-update-public.pem'), key || '')
  if (!key) console.warn('未指定更新公钥，应用仅提示新版本，不会下载或执行更新。')
  console.log(lines.join('\n'))
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
