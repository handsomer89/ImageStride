const path = require('node:path')
const fs = require('node:fs/promises')
const { createHash, randomUUID } = require('node:crypto')
const { promisify } = require('node:util')
const decompress = promisify(require('node:zlib').brotliDecompress)

const { createSources } = require('./hub-sources.cjs')
const { createStats } = require('./hub-stats.cjs')
const { requestPublic, pagedStats } = require('./hub-transport.cjs')
const { cloudflare } = require('./hub-endpoint.json')
const directories = { preset: 'presets', workflow: 'workflows', model: 'models' }
const digestPattern = /^[a-f0-9]{64}$/
const indexTTL = 10 * 60 * 1000
const MiB = 1024 * 1024
const decoder = new TextDecoder('utf-8', { fatal: true })

function verifyDigest(bytes, digest) {
  if (createHash('sha256').update(bytes).digest('hex') !== digest)
    throw Error('共享文件校验失败，请刷新共享库后重试。')
}

// Only manifests are mutable. Page, search and image addresses are derived
// from digests, with no URL, file path or content type supplied by the index.
async function partTarget(request, source, dir) {
  const { part, digest, kind, refresh } = request
  const index = part === 'start'
  const fields = ['kind', 'source', 'part', index ? 'refresh' : 'digest']
  if (
    kind === 'model' ||
    !['start', 'page', 'search', 'image'].includes(part) ||
    Object.keys(request).some((key) => !fields.includes(key)) ||
    (index
      ? refresh !== undefined && typeof refresh !== 'boolean'
      : typeof digest !== 'string' || !digestPattern.test(digest))
  )
    throw Error('共享库分页请求无效。')
  if (part === 'image') {
    return {
      source: source.id,
      key: digest + '.webp',
      url: source.url + 'previews/' + digest + '.webp',
      index: false,
      limit: 192 * 1024,
      validate(bytes) {
        verifyDigest(bytes, digest)
        if (
          bytes.length < 30 ||
          bytes.toString('latin1', 0, 4) !== 'RIFF' ||
          bytes.readUInt32LE(4) !== bytes.length - 8 ||
          bytes.toString('latin1', 8, 16) !== 'WEBPVP8 '
        )
          throw Error('共享文件图像格式无效。')
        return 'data:image/webp;base64,' + bytes.toString('base64')
      },
    }
  }
  const { parseHubPart } = await import('./hub-index.mjs')
  const limit = index ? 2 * MiB : part === 'page' ? 128 * 1024 : 16 * MiB
  return {
    source: source.id,
    key: index ? source.id + '-' + dir + '-index.isidx' : digest + '.isidx',
    url: source.url + 'pages/' + dir + '/' + (index ? 'index' : digest) + '.isidx',
    index,
    limit,
    async validate(bytes) {
      if (!index) verifyDigest(bytes, digest)
      const { buffer, engine } = await decompress(bytes, { maxOutputLength: limit, info: true })
      if (engine.bytesWritten !== bytes.length) throw Error('共享文件包含多余内容。')
      const text = decoder.decode(buffer)
      parseHubPart(JSON.parse(text), kind, part)
      return text
    },
  }
}

async function target(request, sources) {
  if (
    !request ||
    typeof request !== 'object' ||
    Array.isArray(request) ||
    typeof request.kind !== 'string' ||
    !Object.hasOwn(directories, request.kind)
  )
    throw Error('共享库类型无效。')
  const { kind, id, version, digest, preview } = request
  const source = await sources.resolve(kind, request.source)
  const base = source.url
  const dir = directories[kind]
  if (Object.hasOwn(request, 'part')) return partTarget(request, source, dir)
  const { hubCode, parseHubIndex } = await import('./hub-index.mjs')
  if (!Object.hasOwn(request, 'id')) {
    if (
      Object.keys(request).some((k) => k !== 'kind' && k !== 'refresh' && k !== 'source') ||
      (request.refresh !== undefined && typeof request.refresh !== 'boolean')
    )
      throw Error('共享索引请求无效。')
    return {
      source: source.id,
      key: source.id + '-' + dir + '-index.json',
      url: base + dir + '/index.json',
      limit: MiB,
      index: true,
      validate(bytes) {
        const text = decoder.decode(bytes)
        parseHubIndex(text, kind)
        return text
      },
    }
  }
  hubCode({ kind, id, version })
  if (
    Object.keys(request).some((k) => !['kind', 'id', 'version', 'digest', 'preview', 'source'].includes(k)) ||
    typeof digest !== 'string' ||
    !digestPattern.test(digest) ||
    typeof preview !== 'boolean' ||
    (!preview && kind === 'model')
  )
    throw Error('共享文件请求无效。')
  const suffix = preview ? '.preview.json' : kind === 'preset' ? '.islook' : '.isflow'
  return {
    source: source.id,
    key: digest + suffix,
    url: base + dir + '/' + id + '/' + version + suffix,
    index: false,
    limit: preview ? 260 * 1024 : kind === 'preset' ? MiB : 96 * 1024,
    validate(bytes) {
      verifyDigest(bytes, digest)
      const text = decoder.decode(bytes)
      JSON.parse(text)
      return text
    },
  }
}

async function download(client, { url, limit, token, body, timeout = 15000 }) {
  const headers = {}
  if (token) headers.Authorization = 'Bearer ' + token
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await client.fetch(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers,
    body,
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(timeout),
  })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw Error('未能读取共享文件。')
  }
  const reader = response.body.getReader()
  const chunks = []
  let total = 0,
    finished = false
  try {
    if (Number(response.headers.get('content-length')) > limit) throw Error('共享文件过大。')
    while (true) {
      const { done, value } = await reader.read()
      if (done) {
        finished = true
        break
      }
      total += value.byteLength
      if (total > limit) throw Error('共享文件过大。')
      chunks.push(value)
    }
  } finally {
    if (!finished) await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total)
}

async function cacheFile(dir, file, bytes) {
  const tmp = file + '.' + randomUUID() + '.tmp'
  await fs.mkdir(dir, { recursive: true })
  try {
    await fs.writeFile(tmp, bytes, { flag: 'wx' })
    await fs.rename(tmp, file)
  } finally {
    await fs.unlink(tmp).catch(() => {})
  }
}

// Only evict cached public resources. A downloaded local preset or workflow lives
// in its own library and must never disappear with an offline cache entry.
async function trimCache(dir) {
  const keys = (await fs.readdir(dir)).filter((k) =>
    /^[a-f0-9]{64}\.(?:preview\.json|islook|isflow|isidx|webp)$/.test(k),
  )
  if (keys.length < 96) return
  let total = 0
  const files = []
  for (const key of keys) {
    const file = path.join(dir, key)
    const info = await fs.lstat(file).catch(() => null)
    if (info?.isFile()) {
      files.push({ file, info })
      total += info.size
    }
  }
  if (total <= 96 * MiB && files.length <= 1024) return
  files.sort((a, b) => b.info.mtimeMs - a.info.mtimeMs)
  while (files.length && (total > 80 * MiB || files.length > 960)) {
    const { file, info } = files.pop()
    await fs.unlink(file).catch(() => {})
    total -= info.size
  }
}

function createHub(profile, getSession, fetchCustom = requestPublic, dir = profile) {
  const sources = createSources(profile)
  const stats = createStats(path.join(profile, 'stats'), sources, (url, options) =>
    url.startsWith(cloudflare) &&
    (url === cloudflare + 'v1/preset' ||
      url === cloudflare + 'v1/workflow' ||
      (url.startsWith(cloudflare + 'v2/') && pagedStats(new URL(url))))
      ? download(getSession(), { url, ...options })
      : fetchCustom(url, options),
  )
  const pending = new Map()
  const legacy = new Map()
  let nextTrim = 0
  async function readFile(resource, refresh) {
    const file = path.join(dir, resource.key)
    let cached
    try {
      const info = await fs.lstat(file)
      if (info.isFile() && info.size <= resource.limit) {
        cached = await resource.validate(await fs.readFile(file))
        const age = Date.now() - info.mtimeMs
        if (!resource.index || (!refresh && age >= 0 && age < indexTTL)) return { text: cached, cached: true }
      }
    } catch {
      /* Missing or corrupt public cache entries are re-fetched. */
    }
    try {
      const bytes =
        resource.source === 'official' || resource.source === 'cloudflare'
          ? await download(getSession(), resource)
          : await fetchCustom(resource.url, { limit: resource.limit })
      const text = await resource.validate(bytes)
      await cacheFile(dir, file, bytes).catch(() => {})
      if (Date.now() >= nextTrim) {
        nextTrim = Date.now() + 60000
        void trimCache(dir).catch(() => {})
      }
      return { text, cached: false }
    } catch (error) {
      if (cached !== undefined)
        return { text: cached, cached: true, warning: '暂时无法更新，已显示上次保存的共享库。' }
      if (error?.code === 'HUB_NOT_FOUND' && resource.index) throw error
      if (error?.message?.startsWith('共享文件')) throw error
      throw Error('无法连接共享库或文件无效，请检查网络后重试。仍可从本地文件导入。')
    }
  }
  async function read(request) {
    const resource = await target(request, sources)
    if (resource.index && request.refresh) stats.invalidate()
    const probe = request.part === 'start' && !['official', 'cloudflare'].includes(resource.source)
    const fallback = () => read({ kind: request.kind, source: resource.source, refresh: request.refresh })
    if (probe && !request.refresh && legacy.get(resource.key) > Date.now()) return fallback()
    const key = resource.url + '@' + resource.key + (request.refresh ? '!' : '')
    if (!pending.has(key))
      pending.set(
        key,
        readFile(resource, request.refresh).finally(() => pending.delete(key)),
      )
    try {
      const data = await pending.get(key)
      if (probe) legacy.delete(resource.key)
      return resource.index ? { ...data, source: resource.source } : data
    } catch (error) {
      // Only an explicit 404 on the same custom origin opts into the old catalog.
      if (!probe || error?.code !== 'HUB_NOT_FOUND') throw error
      legacy.set(resource.key, Date.now() + indexTTL)
      return fallback()
    }
  }
  return { configure: (change) => sources.configure(change), stats, read }
}
module.exports = { createHub }
