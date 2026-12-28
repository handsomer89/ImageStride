// Shared by the offline release tool and the main process. The signature is
// over the exact UTF-8 manifest bytes, including the final newline.
const { createHash, createPublicKey, verify } = require('node:crypto')
const { createReadStream } = require('node:fs')
const { lstat } = require('node:fs/promises')

// One v1 manifest per target. In particular, existing Windows clients
// require exactly two assets in the original ImageStride-update.json.
const targets = [
  { id: 'win-x64', platform: 'win32', arch: 'x64', kinds: ['setup', 'portable'] },
  { id: 'linux-x64', platform: 'linux', arch: 'x64', kinds: ['appimage'] },
  { id: 'mac-arm64', platform: 'darwin', arch: 'arm64', kinds: ['dmg'] },
].map((target) => {
  const suffix = target.platform === 'win32' ? '' : '-' + target.id
  return {
    ...target,
    manifestName: 'ImageStride-update' + suffix + '.json',
    sums: 'SHA256SUMS' + suffix + '.txt',
    publicName: 'ImageStride-update-public' + suffix + '.pem',
  }
})
const { kinds, manifestName } = targets[0]
const maxBytes = 2 ** 31
const maxManifest = 64 * 1024

class UpdateError extends Error {}
function expect(condition, code = 'invalid') {
  if (!condition) throw new UpdateError(code)
}

// Release tags follow the three numeric components in package.json.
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

function targetFor(kind) {
  const target = targets.find((item) => item.kinds.includes(kind))
  expect(target)
  return target
}

function assetName(version, kind) {
  expect(validVersion(version))
  const { id } = targetFor(kind)
  const suffix = { setup: '-setup.exe', portable: '-portable.zip', appimage: '.AppImage', dmg: '.dmg' }
  return 'ImageStride-' + version + '-' + id + suffix[kind]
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

function verifyManifest(raw, signature, key, version, kind = 'setup') {
  const { platform, arch, kinds } = targetFor(kind)
  let manifest
  try {
    expect(raw.length <= maxManifest && signature.length === 64, 'signature')
    expect(verify(null, raw, publicPem(key), signature), 'signature')
    manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
  } catch {
    throw new UpdateError('signature')
  }
  expect(manifest?.format === 'ImageStrideUpdate/1' && manifest.version === version)
  expect(manifest.platform === platform && manifest.arch === arch)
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
  targets,
  targetFor,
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
