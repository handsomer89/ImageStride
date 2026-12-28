// Shared by the offline release tool and the main process. The signature is
// over the exact UTF-8 manifest bytes, including the final newline.
const { createHash, createPublicKey, verify } = require('node:crypto')
const { createReadStream } = require('node:fs')
const { lstat } = require('node:fs/promises')

const manifestName = 'ImageStride-update.json'
const kinds = ['setup', 'portable']
const maxBytes = 2 ** 31
const maxManifest = 64 * 1024

class UpdateError extends Error {}
function expect(condition, code = 'invalid') {
  if (!condition) throw new UpdateError(code)
}

// Windows release tags follow the three numeric components in package.json.
function validVersion(version) {
  return (
    typeof version === 'string' &&
    /^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/.test(version) &&
    version.split('.').every((n) => Number(n) <= 65535)
  )
}
function newer(next, current) {
  expect(validVersion(next) && validVersion(current))
  const from = current.split('.').map(Number)
  const changes = next.split('.').map((n, i) => Number(n) - from[i])
  return changes.find((n) => n !== 0) > 0
}

function assetName(version, kind) {
  expect(validVersion(version) && kinds.includes(kind))
  return 'ImageStride-' + version + '-win-x64-' + (kind === 'setup' ? 'setup.exe' : 'portable.zip')
}

function publicPem(pem) {
  // createPublicKey alone also accepts private keys. Never copy the input
  // to metadata. Only embed a normalized Ed25519 public SPKI.
  try {
    expect(typeof pem === 'string' && pem.startsWith('-----BEGIN PUBLIC KEY-----'), 'signature')
    const key = createPublicKey(pem)
    const encoded = key.export({ format: 'pem', type: 'spki' })
    expect(
      key.asymmetricKeyType === 'ed25519' && encoded.trim() === pem.trim().replaceAll('\r\n', '\n'),
      'signature',
    )
    return encoded
  } catch {
    throw new UpdateError('signature')
  }
}

function verifyManifest(raw, signature, key, version) {
  let manifest
  try {
    expect(raw.length <= maxManifest && signature.length === 64, 'signature')
    expect(verify(null, raw, publicPem(key), signature), 'signature')
    manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
  } catch {
    throw new UpdateError('signature')
  }
  expect(manifest?.format === 'ImageStrideUpdate/1' && manifest.version === version)
  expect(manifest.platform === 'win32' && manifest.arch === 'x64')
  expect(
    typeof manifest.notes === 'string' && manifest.notes.trim().length > 0 && manifest.notes.length <= 12000,
  )
  expect(Array.isArray(manifest.files) && manifest.files.length === kinds.length)
  for (const kind of kinds) {
    const file = manifest.files.find((item) => item?.kind === kind)
    expect(file && file.name === assetName(version, kind))
    expect(Number.isSafeInteger(file.size) && file.size > 0 && file.size <= maxBytes)
    expect(typeof file.sha256 === 'string' && /^[a-f0-9]{64}$/.test(file.sha256))
  }
  return manifest
}

async function digest(file) {
  const hash = createHash('sha256')
  const before = await lstat(file)
  expect(before.isFile() && before.size > 0 && before.size <= maxBytes, 'integrity')
  for await (const bytes of createReadStream(file)) hash.update(bytes)
  const after = await lstat(file)
  expect(
    after.isFile() &&
      before.ino === after.ino &&
      before.size === after.size &&
      before.mtimeMs === after.mtimeMs,
    'integrity',
  )
  return { size: before.size, sha256: hash.digest('hex') }
}

module.exports = {
  manifestName,
  kinds,
  maxBytes,
  maxManifest,
  UpdateError,
  expect,
  validVersion,
  newer,
  assetName,
  publicPem,
  verifyManifest,
  digest,
}
