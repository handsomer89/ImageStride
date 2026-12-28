const {
  UpdateError,
  expect,
  newer,
  assetName,
  verifyManifest,
  targetFor,
  maxBytes,
  maxManifest,
} = require('./update-manifest.cjs')

const releases = 'https://github.com/handsomer89/ImageStride/releases'
const latest = 'https://api.github.com/repos/handsomer89/ImageStride/releases/latest'
const cdn = new Set(['https://release-assets.githubusercontent.com', 'https://objects.githubusercontent.com'])
const assetUrl = (version, name) => releases + '/download/v' + version + '/' + name

// Fixed endpoints only. Follow GitHub's one signed asset redirect manually,
// never widening trust to an arbitrary host or accepting a URL from a feed.
async function get(request, url, signal, limit) {
  const options = {
    method: 'GET',
    credentials: 'omit',
    redirect: 'manual',
    cache: 'no-store',
    signal,
    headers: { 'User-Agent': 'ImageStride', 'Accept-Encoding': 'identity' },
  }
  let response = await request(url, options)
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    await response.body?.cancel()
    let target
    try {
      target = new URL(response.headers.get('location'))
    } catch {
      throw new UpdateError('invalid')
    }
    expect(url !== latest && target.protocol === 'https:' && cdn.has(target.origin))
    expect(!target.username && !target.password && !target.hash)
    response = await request(target.href, options)
  }
  if (response.status !== 200 || !response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw new UpdateError(response.status === 200 ? 'integrity' : 'network')
  }
  return response.body
}

async function bytes(request, url, signal, limit) {
  const body = await get(request, url, signal, limit)
  let received = 0
  const parts = []
  for await (const part of body) {
    received += part.length
    expect(received <= limit)
    parts.push(part)
  }
  return Buffer.concat(parts, received)
}

function asset(release, version, name, max, code = 'invalid') {
  const matches = release.assets.filter((entry) => entry?.name === name)
  const file = matches[0]
  expect(
    matches.length === 1 &&
      file.state === 'uploaded' &&
      file.browser_download_url === assetUrl(version, name),
    code,
  )
  expect(Number.isSafeInteger(file.size) && file.size > 0 && file.size <= max, code)
  return file
}

async function checkRelease(request, signal, current, kind, key) {
  const metadata = await bytes(request, latest, signal, 1024 * 1024)
  let release
  try {
    release = JSON.parse(metadata.toString('utf8'))
  } catch {
    throw new UpdateError('invalid')
  }
  expect(release?.draft === false && release.prerelease === false && Array.isArray(release.assets))
  expect(typeof release.tag_name === 'string' && release.tag_name.startsWith('v'))
  const version = release.tag_name.slice(1)
  expect(release.html_url === releases + '/tag/v' + version)
  if (!newer(version, current)) return null
  // A Windows-only release must not light the update badge for Linux or macOS.
  let binary
  if (kind !== 'manual') {
    const name = assetName(version, kind)
    expect(release.assets.some((item) => item?.name === name), 'unavailable')
    binary = asset(release, version, name, maxBytes)
  }
  if (!key || kind === 'manual') {
    const notes = typeof release.body === 'string' ? release.body.slice(0, 12000) : ''
    return { version, notes }
  }
  const { manifestName } = targetFor(kind)
  const json = asset(release, version, manifestName, maxManifest, 'signature')
  const sig = asset(release, version, manifestName + '.sig', 64, 'signature')
  const raw = await bytes(request, assetUrl(version, json.name), signal, json.size)
  const signature = await bytes(request, assetUrl(version, sig.name), signal, sig.size)
  expect(raw.length === json.size && signature.length === sig.size, 'signature')
  const manifest = verifyManifest(raw, signature, key, version, kind)
  const file = manifest.files.find((item) => item.kind === kind)
  expect(binary.size === file.size, 'integrity')
  return { version, notes: manifest.notes, raw, signature, file }
}

function openAsset(request, signal, version, file) {
  return get(request, assetUrl(version, file.name), signal, file.size)
}

module.exports = { checkRelease, releases, openAsset }
