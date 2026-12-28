'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { isIP } = require('node:net')
const { cloudflare, github: githubRoot } = require('./hub-endpoint.json')

const github = Object.freeze({
  id: 'official',
  name: 'GitHub',
  official: true,
  url: githubRoot,
})
const mirror = Object.freeze({
  id: 'cloudflare',
  name: 'Cloudflare',
  official: true,
  url: cloudflare,
  stats: cloudflare,
})
const builtins = [github, mirror]
const kinds = ['preset', 'workflow']
const maxBytes = 1024 * 1024
const queues = new Map()
const forbidden = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/u

// No DNS or network access while reading preferences. The transport also
// checks resolved addresses before it makes a connection.
function publicHost(host) {
  if (
    isIP(host) ||
    host.length > 253 ||
    !host.includes('.') ||
    /(?:^|\.)(?:localhost|localdomain|local|internal|intranet|corp|lan|home|arpa|onion|invalid|localtest\.me|lvh\.me|nip\.io|sslip\.io|xip\.io)$/i.test(
      host,
    )
  )
    return false
  return host.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
}

function invalidAddress() {
  throw Error('请填写公开的 HTTPS 域名地址，不能包含 IP、本机地址、凭据、参数或可疑路径。')
}

// Inspect the original path before WHATWG URL parsing can erase traversal
// segments. Decode each segment exactly once and re-encode a single spelling.
function rootAddress(value, stats = false) {
  if (typeof value !== 'string' || value.length > 2048 || forbidden.test(value)) invalidAddress()
  const match = /^https:\/\/([^/?#\\\s@%]+)(\/[^?#\\]*)?$/i.exec(value.trim())
  if (!match || !/^[^:]+(?::443)?$/.test(match[1])) invalidAddress()
  let url, parts
  try {
    url = new URL('https://' + match[1] + '/')
    parts = (match[2] || '/').slice(1).split('/').map(decodeURIComponent)
  } catch {
    invalidAddress()
  }
  if (!publicHost(url.hostname) || url.username || url.password || url.port) invalidAddress()
  if (parts.at(-1) === '') parts.pop()
  for (const segment of parts) {
    if (
      !segment ||
      segment !== segment.trim() ||
      segment.endsWith('.') ||
      segment.includes('..') ||
      !/^[\p{L}\p{N}\p{M}_.~+ -]+$/u.test(segment)
    )
      invalidAddress()
  }
  const index = !stats && parts.at(-1) === 'index.json' && ['presets', 'workflows'].includes(parts.at(-2))
  if (index) parts.splice(-2)
  if (/\.(?:json|isflow|islook|html?|php|exe|js|zip)$/i.test(parts.at(-1))) invalidAddress()
  let host = url.hostname
  if (
    !stats &&
    ['github.com', 'www.github.com', 'raw.githubusercontent.com', 'gitee.com', 'www.gitee.com'].includes(host)
  ) {
    const github = !host.endsWith('gitee.com')
    const raw = host === 'raw.githubusercontent.com'
    const [account, project, ...tail] = parts
    const repo = project?.replace(/\.git$/i, '')
    if (![account, repo].every((s) => s && /^[a-z0-9_][a-z0-9_.-]{0,99}$/i.test(s))) invalidAddress()
    if (!raw && tail[0] === 'blob' && !index) invalidAddress()
    if (!raw && tail.length && (!['tree', 'raw', 'blob'].includes(tail.shift()) || !tail.length))
      invalidAddress()
    if (tail[0] === 'refs' && tail[1] === 'heads' && tail.length >= 3) tail.splice(0, 2)
    if (!tail.length) tail.push(github ? 'main' : 'master')
    host = github ? 'raw.githubusercontent.com' : 'gitee.com'
    const owner =
      github && account.toLowerCase() === 'handsomer89' && repo.toLowerCase() === 'imagestride-hub'
        ? ['handsomer89', 'ImageStride-Hub']
        : [account, repo]
    parts = [...owner, ...(github ? [] : ['raw']), ...tail]
  }
  const root = 'https://' + host + '/' + parts.map((part) => encodeURIComponent(part) + '/').join('')
  if (root.length > 2048) invalidAddress()
  return root
}

function source(name, value, stats) {
  const url = rootAddress(value)
  const fixed = builtins.find((entry) => entry.url === url)
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 64 || forbidden.test(name))
    throw Error('请输入 1 至 64 个字符的共享源名称。')
  name = name.trim()
  if (fixed ? name !== fixed.name : builtins.some((entry) => entry.name.toLowerCase() === name.toLowerCase()))
    throw Error('官方共享库的名称和地址不能更改。')
  const id = fixed?.id ?? createHash('sha256').update(url).digest('hex').slice(0, 16)
  const item = { id, name, url }
  if (fixed) item.official = true
  if (stats !== undefined && !(typeof stats === 'string' && !stats.trim()))
    item.stats = rootAddress(stats, true)
  return item
}

function restore(data) {
  // GitHub is always statistics-free, even if an earlier version saved an
  // override. Cloudflare follows the bundled endpoint unless set or disabled.
  const current = { ...mirror }
  const override = data?.officialStats?.[mirror.id]
  if (override !== undefined) {
    delete current.stats
    if (override !== null) {
      try {
        current.stats = rootAddress(override, true)
      } catch {} // Never enable a malformed endpoint.
    }
  }
  const known = new Map([
    [github.id, { ...github }],
    [mirror.id, current],
  ])
  const seen = new Set()
  if (Array.isArray(data?.sources)) {
    for (const item of data.sources) {
      if (typeof item?.id !== 'string' || typeof item.url !== 'string') continue
      try {
        const verified = source(item.name, item.url, item.stats)
        if (verified.official || verified.id !== item.id) continue
        // An ambiguous entry cannot opt the user in to a statistics server.
        if (seen.has(item.id)) {
          known.delete(item.id)
          continue
        }
        seen.add(item.id)
        known.set(item.id, verified)
      } catch {} // One broken saved entry cannot authorize a request or disable other sources.
    }
  }
  const active = { preset: mirror.id, workflow: mirror.id, model: github.id }
  for (const kind of kinds) {
    const id = data?.active?.[kind]
    if (known.has(id)) active[kind] = id
  }
  return { sources: [...known.values()], active }
}

function lookup(state, id) {
  const found = state.sources.find((item) => item.id === id)
  if (!found) throw Error('共享源不存在，请重新选择已保存的来源。')
  return found
}

function changeSource(state, change) {
  if (!change || typeof change !== 'object' || Array.isArray(change)) throw Error('共享源设置无效。')
  const { action, kind, id } = change
  const allowed = {
    save: ['name', 'url', 'stats', 'kind', 'id', 'official'],
    activate: ['kind', 'id'],
    remove: ['id'],
    reset: ['kind'],
  }
  if (
    typeof action !== 'string' ||
    !Object.hasOwn(allowed, action) ||
    Object.keys(change).some((key) => key !== 'action' && !allowed[action].includes(key))
  )
    throw Error('共享源操作无效。')
  if (action === 'save' && id === github.id) throw Error('GitHub 来源固定，不支持统计服务。')
  const statsOnly = action === 'save' && kind === undefined && id === mirror.id
  if (action !== 'remove' && !statsOnly && !kinds.includes(kind))
    throw Error('仅预设和工作流可以切换共享源。')
  if (action === 'reset') {
    state.active[kind] = mirror.id
  } else if (action === 'activate') {
    state.active[kind] = lookup(state, id).id
  } else if (action === 'remove') {
    if (lookup(state, id).official) throw Error('不能移除官方共享库。')
    state.sources = state.sources.filter((item) => item.id !== id)
    for (const key of kinds) if (state.active[key] === id) state.active[key] = mirror.id
  } else {
    const previous = id !== undefined ? lookup(state, id) : undefined
    const next = source(
      previous?.official && change.name === undefined ? previous.name : change.name,
      previous?.official && change.url === undefined ? previous.url : change.url,
      change.stats,
    )
    if ((previous?.official || next.official) && previous?.id !== next.id)
      throw Error('官方共享库的名称和地址不能更改。')
    if (change.official !== undefined && change.official !== next.official)
      throw Error('不能更改官方共享库标识。')
    const existing = state.sources.find((item) => item.id === next.id)
    if (
      existing &&
      (existing.url !== next.url ||
        (previous ? previous !== existing : existing.name !== next.name || existing.stats !== next.stats))
    )
      throw Error('共享源地址已存在，请选择对应来源修改。')
    const replace = previous ?? existing
    if (replace) {
      state.sources[state.sources.indexOf(replace)] = next
      for (const key of kinds) if (state.active[key] === replace.id) state.active[key] = next.id
    } else state.sources.push(next)
    if (!statsOnly) state.active[kind] = next.id
  }
}

const identity = (s) => [s.dev, s.ino, s.birthtimeNs].join('/')
const stamp = (s) => [identity(s), s.size, s.mtimeNs, s.ctimeNs].join('/')
const missing = (error) => {
  if (error.code !== 'ENOENT') throw error
}
const storageError = () => Error('共享源配置目录或文件已改变，请检查存储位置。')

async function directory(dir, create) {
  const stat = await fs.lstat(dir, { bigint: true }).catch(missing)
  if (!stat && !create) return
  if (!stat) {
    const parent = path.dirname(dir)
    if (parent === dir) throw storageError()
    await directory(parent, true)
    await fs.mkdir(dir).catch((error) => {
      if (error.code !== 'EEXIST') throw error
    })
    return directory(dir, false)
  }
  if (!stat.isDirectory() || path.relative(dir, await fs.realpath(dir))) throw storageError()
  return identity(stat)
}

async function inspect(file) {
  const stat = await fs.lstat(file, { bigint: true }).catch(missing)
  if (!stat) return
  if (!stat.isFile() || stat.nlink !== 1n || path.relative(file, await fs.realpath(file)))
    throw storageError()
  return stat
}

async function load(dir, file) {
  const folder = await directory(dir, false)
  const info = folder && (await inspect(file))
  let data
  if (info && info.size <= BigInt(maxBytes)) {
    const input = await fs.open(file, 'r')
    try {
      if (stamp(await input.stat({ bigint: true })) !== stamp(info)) throw storageError()
      const bytes = Buffer.alloc(Number(info.size))
      let offset = 0
      while (offset < bytes.length) {
        const { bytesRead } = await input.read(bytes, offset, bytes.length - offset, offset)
        if (!bytesRead) throw storageError()
        offset += bytesRead
      }
      if (stamp(await input.stat({ bigint: true })) !== stamp(info)) throw storageError()
      try {
        data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
      } catch {} // A truncated configuration reads as the official defaults.
    } finally {
      await input.close()
    }
  }
  return { state: restore(data), folder, prior: info && stamp(info) }
}

async function persist(dir, file, { state, folder, prior }) {
  const officialStats = {}
  for (const item of state.sources)
    if (item.id === mirror.id && item.stats !== cloudflare) officialStats[item.id] = item.stats ?? null
  const content = JSON.stringify({
    sources: state.sources.filter((entry) => !entry.official),
    active: state.active,
    officialStats,
  })
  if (Buffer.byteLength(content) > maxBytes) throw Error('共享源配置过大，请移除不再使用的来源。')
  const home = await directory(dir, true)
  if (!home || (folder && home !== folder)) throw storageError()
  const temp = path.join(dir, '.hub-sources.' + randomUUID() + '.tmp')
  const handle = await fs.open(temp, 'wx', 0o600)
  let owner
  try {
    try {
      owner = identity(await handle.stat({ bigint: true }))
      await handle.writeFile(content)
      await handle.sync()
    } finally {
      await handle.close()
    }
    const current = await inspect(file)
    const staged = await inspect(temp)
    if (
      (current && stamp(current)) !== prior ||
      !staged ||
      identity(staged) !== owner ||
      (await directory(dir, false)) !== home
    )
      throw storageError()
    await fs.rename(temp, file)
  } catch (error) {
    const remaining = await inspect(temp).catch(() => undefined)
    if (
      remaining &&
      identity(remaining) === owner &&
      (await directory(dir, false).catch(() => undefined)) === home
    )
      await fs.unlink(temp).catch(() => {})
    throw error
  }
}

function createSources(dir) {
  if (!path.isAbsolute(dir)) throw storageError()
  dir = path.resolve(dir)
  const file = path.join(dir, 'hub-sources.json')
  const key = process.platform === 'win32' ? file.toLowerCase() : file
  // Multiple windows can instantiate separate services for the same profile.
  // Serialize the full read-modify-rename, including reads after a failed save.
  function sequence(operation) {
    const result = (queues.get(key) ?? Promise.resolve()).then(operation)
    const tail = result
      .catch(() => {})
      .finally(() => {
        if (queues.get(key) === tail) queues.delete(key)
      })
    queues.set(key, tail)
    return result
  }
  // Simultaneous lookups must reach the shared request map together, even
  // when a local response finishes faster than the next settings file read.
  // A queued change in any window invalidates this in-flight snapshot.
  let reading
  async function readState() {
    if (!reading || reading.tail !== queues.get(key)) {
      const record = sequence(() => load(dir, file))
      reading = { record, tail: queues.get(key) }
    }
    const current = reading
    try {
      return (await current.record).state
    } finally {
      if (reading === current) reading = undefined
    }
  }
  return {
    configure(change) {
      return sequence(async () => {
        const record = await load(dir, file)
        if (change !== undefined) {
          changeSource(record.state, change)
          await persist(dir, file, record)
        }
        return record.state
      })
    },
    async resolve(kind, sourceId) {
      if (kind !== 'model' && !kinds.includes(kind)) throw Error('共享库类型无效。')
      if (kind === 'model' && sourceId !== undefined && sourceId !== github.id)
        throw Error('模型共享库仅允许 GitHub 官方来源。')
      const state = await readState()
      return { ...lookup(state, sourceId === undefined ? state.active[kind] : sourceId) }
    },
  }
}

module.exports = { createSources }
