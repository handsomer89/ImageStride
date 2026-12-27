// Run the inventory check before creating portable assets. Only the unpacked
// Windows application enters the ZIP. User data, models and the video stay out.
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { createReadStream } = require('node:fs')
const { lstat, readdir, rename, rm, writeFile } = require('node:fs/promises')
const { join, resolve } = require('node:path')
const { execFileSync } = require('node:child_process')
const { version } = require('../package.json')

async function digest(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

async function main() {
  assert.equal(process.platform, 'win32')
  assert.match(version, /^\d+\.\d+\.\d+$/)
  const root = resolve(__dirname, '..')
  const folder = join(root, 'release', version)
  const app = join(folder, 'win-unpacked')
  const setup = 'ImageStride-' + version + '-win-x64-setup.exe'
  const portable = 'ImageStride-' + version + '-win-x64-portable.zip'
  const tmp = join(folder, portable + '.' + process.pid + '.tmp')
  for (const path of [join(root, 'release'), folder, app]) assert.ok((await lstat(path)).isDirectory(), path)
  assert.ok((await lstat(join(folder, setup))).isFile(), '先运行 npm run build:win -- --publish never')
  for (const path of await readdir(app, { recursive: true, withFileTypes: true })) {
    assert.ok(path.isFile() || path.isDirectory(), '应用目录不能含链接')
    assert.doesNotMatch(
      path.name,
      /\.(?:7z|onnx|gguf|safetensors|ckpt|mp4|mkv|sqlite3?|nef|dng|cr[23]|isflow|islook)$/i,
    )
  }
  execFileSync(process.execPath, [join(root, 'tests', 'desktop', 'package.mjs')], {
    cwd: root,
    windowsHide: true,
    stdio: 'inherit',
  })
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
    run('a', '-tzip', '-mx=5', '-mmt=4', '-bsp0', '-bb0', tmp, '.\\*')
    run('t', '-bsp0', '-bb0', tmp)
    await rename(tmp, join(folder, portable))
  } finally {
    await rm(tmp, { force: true })
  }
  const lines = []
  for (const file of [setup, portable]) lines.push((await digest(join(folder, file))) + '  ' + file)
  await writeFile(join(folder, 'SHA256SUMS.txt'), lines.join('\n') + '\n')
  console.log(lines.join('\n'))
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
