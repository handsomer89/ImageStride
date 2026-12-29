'use strict'
const path = require('node:path')
const fs = require('node:fs')
const { createHash } = require('node:crypto')
const { Transform } = require('node:stream')
const { pipeline } = require('node:stream/promises')
const { createInflateRaw } = require('node:zlib')
const { openModel, dispose } = require('../../models/transport.cjs')
const { token } = require('../../generation/weights/files.cjs')
const { targets, version } = require('./assets.json')

const asset = process.arch === 'x64' ? targets[process.platform] : undefined
const binary = process.platform === 'win32' ? 'imagestride-ort.exe' : 'imagestride-ort'
const helper = __dirname.includes('app.asar' + path.sep)
  ? path.join(process.resourcesPath, 'vision-helper', binary)
  : path.resolve(__dirname, '../../../.cache/vision-helper', process.platform + '-x64', binary)

function validate(test) {
  if (!test) throw Error('ORT integrity check failed')
}

function verifier({ bytes, sha256 }, progress) {
  const digest = createHash('sha256')
  let count = 0
  return new Transform({
    transform(chunk, _, next) {
      count += chunk.length
      if (count > bytes) return next(Error('ORT size exceeded'))
      digest.update(chunk)
      progress?.(count)
      next(null, chunk)
    },
    flush(next) {
      next(count === bytes && digest.digest('hex') === sha256 ? null : Error('ORT digest mismatch'))
    },
  })
}

const verified = new Map()
async function verify(directory, spec = asset, signal) {
  signal?.throwIfAborted()
  // Two same-size writes in one filesystem tick can share all timestamps.
  // Cache only a digest taken after that tick (up to two seconds on FAT).
  // Waiting until a later lookup to check the age would reuse a stale hash.
  const cutoff = BigInt(Date.now() - 2000)
  validate(!path.relative(await fs.promises.realpath(directory), directory))
  validate((await fs.promises.lstat(directory)).isDirectory())
  validate((await fs.promises.readdir(directory)).length === Object.keys(spec.files).length)
  for (const [name, file] of Object.entries(spec.files)) {
    const full = path.join(directory, name)
    const stat = await fs.promises.lstat(full, { bigint: true })
    validate(stat.isFile() && stat.nlink === 1n && stat.size === BigInt(file.bytes))
    const key = token(stat) + '/' + file.sha256
    const cacheable = stat.ino !== 0n && stat.mtimeMs < cutoff && stat.ctimeMs < cutoff
    if (cacheable && verified.get(full) === key) continue
    verified.delete(full)
    const hash = createHash('sha256')
    for await (const bytes of fs.createReadStream(full, { signal })) hash.update(bytes)
    validate(hash.digest('hex') === file.sha256)
    const after = await fs.promises.lstat(full, { bigint: true })
    validate(after.isFile() && after.nlink === 1n && token(after) === token(stat))
    if (cacheable) verified.set(full, key)
  }
  return path.join(directory, spec.library)
}

// NuGet packages are immutable in this manifest. Each pinned offset points to
// the first raw DEFLATE byte after a ZIP local header. Never follow a path,
// link, offset or length read from an archive. Ignore all non-runtime assets.
async function install(directory, { signal, progress, open = openModel, spec = asset }) {
  const url = ['https://api.nuget.org/v3-flatcontainer', spec.package, version,
    spec.package + '.' + version + '.nupkg'].join('/')
  const staging = await fs.promises.mkdtemp(directory + '.tmp-')
  const archive = path.join(staging, 'runtime.nupkg')
  const output = (file) => fs.createWriteStream(file, { flags: 'wx', mode: 0o600 })
  try {
    const { status, body, header } = await open({ url }, { signal })
    try {
      validate(status === 200 && (!header('content-length') || header('content-length') === String(spec.bytes)))
      await pipeline(body, verifier(spec, progress), output(archive), { signal })
    } finally {
      dispose(body)
    }
    for (const [name, entry] of Object.entries(spec.files)) {
      const { offset: start, compressed } = entry
      const stream = fs.createReadStream(archive, { start, end: start + compressed - 1 })
      await pipeline(stream, createInflateRaw(), verifier(entry), output(path.join(staging, name)), { signal })
    }
    await fs.promises.unlink(archive)
    signal.throwIfAborted()
    await fs.promises.rename(staging, directory)
  } catch (error) {
    await fs.promises.rm(staging, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

module.exports = { asset, helper, verify, install, version }
