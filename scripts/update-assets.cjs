// Prepare only the public inputs to the offline signing tool. As with
// distribute.cjs, never load signing material or publish from a build host.
const assert = require('node:assert/strict')
const { extractFile } = require('@electron/asar')
const { readFile, writeFile } = require('node:fs/promises')
const { join, resolve } = require('node:path')
const { targets, assetName, digest, publicPem } = require('../desktop/update-manifest.cjs')
const { version } = require('../package.json')

async function prepareAssets(id, archive, folder, keyPath) {
  const target = targets.find((entry) => entry.id === id)
  assert.ok(target && target.platform !== 'win32' && archive,
    '用法：node scripts/update-assets.cjs <linux-x64|mac-arm64> <app.asar 路径>')
  const [kind] = target.kinds
  const metadata = JSON.parse(extractFile(resolve(archive), 'package.json').toString())
  const key = keyPath ? publicPem(await readFile(keyPath, 'utf8')) : null
  assert.equal(metadata.version, version, '打包后的版本不匹配')
  assert.equal(metadata.imageStrideUpdateKind, kind, '打包后的更新类型不匹配')
  assert.equal(metadata.imageStrideUpdateKey ?? null, key, '打包后的更新公钥与构建配置不符')
  const name = assetName(version, kind)
  const { sha256 } = await digest(join(folder, name))
  // Invalidate the public sidecar even on unsigned rebuilds.
  await writeFile(join(folder, target.publicName), key || '')
  await writeFile(join(folder, target.sums), sha256 + '  ' + name + '\n')
  if (!key) console.warn('未指定更新公钥，应用仅提示新版本，不会下载更新。')
  console.log(sha256 + '  ' + name)
}

if (require.main === module) {
  const folder = resolve(__dirname, '..', 'release', version)
  prepareAssets(process.argv[2], process.argv[3], folder, process.env.IMAGESTRIDE_UPDATE_PUBLIC_KEY)
    .catch((error) => {
      console.error(error.message)
      process.exitCode = 1
    })
}
module.exports = { prepareAssets }
