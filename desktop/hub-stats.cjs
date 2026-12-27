const path = require('node:path')
const fs = require('node:fs/promises')
const { randomBytes, createHash, randomUUID } = require('node:crypto')
const { requestPublic } = require('./hub-transport.cjs')
const { cloudflare } = require('./hub-endpoint.json')

const maxRows = 10000
const maxPage = 24
// At most 178 bytes per compact row including the longest valid item key.
const cap = 2 * 1024 * 1024
const pageCap = 8 * 1024
const rankCap = 128 * 1024
const cursor = /^(?:-1|0|[1-9][0-9]{0,9})(?:\.[0-9]{1,18})?_[0-9]{1,4}$/
// Keep Cloudflare's existing installation identity. GitHub has no stats store.
const scopeId = (source) => (source.id === 'cloudflare' ? 'official' : source.id)
const fresh = () => ({ downloads: 0, likes: 0, ratingCount: 0, ratingSum: 0, liked: false, myRating: 0 })
const item = /^[a-z][a-z0-9-]{0,47}\.[1-9][0-9]{0,5}$/
const count = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 1_000_000_000
function rating(row, strict = false) {
  if (!row || typeof row !== 'object' || Array.isArray(row) || (strict && Object.keys(row).length !== 6))
    throw Error('缺少排名数据。')
  const { downloads, likes, ratingSum, ratingCount, liked, myRating } = row
  if (
    !count(downloads) ||
    !count(likes) ||
    !count(ratingCount) ||
    !Number.isSafeInteger(ratingSum) ||
    ratingSum < ratingCount ||
    ratingSum > ratingCount * 5 ||
    typeof liked !== 'boolean' ||
    !count(myRating) ||
    myRating > 5 ||
    (liked && !likes) ||
    (myRating && !ratingCount) ||
    (strict &&
      myRating &&
      (ratingSum - myRating < ratingCount - 1 || ratingSum - myRating > 5 * (ratingCount - 1)))
  )
    throw Error('排名数据无效。')
  return { downloads, likes, ratingCount, ratingSum, liked, myRating }
}
function rowsFrom(data, strict = false, keys) {
  const rows = data?.rows
  if (
    !rows ||
    typeof rows !== 'object' ||
    Array.isArray(rows) ||
    (strict && Object.keys(data).length !== 1) ||
    Object.keys(rows).length > (keys?.length ?? maxRows)
  )
    throw Error('共享库排名长度无效。')
  const result = {}
  for (const [key, row] of Object.entries(rows)) {
    if (!item.test(key) || (keys && !keys.includes(key))) throw Error('无效的排名条目。')
    const value = rating(row, strict)
    if (!strict || value.downloads || value.likes || value.ratingCount) result[key] = value
  }
  return result
}
function select(rows, keys) {
  if (!keys) return rows
  return Object.fromEntries(keys.filter((key) => Object.hasOwn(rows, key)).map((key) => [key, rows[key]]))
}
async function load(file) {
  try {
    const stat = await fs.lstat(file)
    if (!stat.isFile() || stat.size > cap) return {}
    return rowsFrom(JSON.parse(await fs.readFile(file, 'utf8')))
  } catch {
    return {}
  }
}
async function persist(file, rows) {
  const keys = Object.keys(rows)
  for (const key of keys.slice(0, Math.max(0, keys.length - maxRows))) delete rows[key]
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    await fs.writeFile(temp, JSON.stringify({ rows }), { flag: 'wx', mode: 0o600 })
    await fs.rename(temp, file)
  } finally {
    await fs.unlink(temp).catch(() => {})
  }
}

// Persist only an anonymous random capability. Changing a repository or its
// statistics endpoint creates a different identity. It never reaches the renderer.
async function identity(folder, source) {
  const scope = createHash('sha256')
    .update(scopeId(source) + '\n' + source.stats)
    .digest('hex')
  const file = path.join(folder, scope + '.identity')
  const token = randomBytes(32).toString('hex')
  try {
    await fs.writeFile(file, token, { flag: 'wx', mode: 0o600 })
    return token
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  const info = await fs.lstat(file)
  if (!info.isFile() || info.size !== 64) throw Error('无法读取匿名标识。')
  const known = await fs.readFile(file, 'utf8')
  if (!/^[a-f0-9]{64}$/.test(known)) throw Error('匿名标识无效。')
  return known
}

async function validate(input) {
  if (!input || !['preset', 'workflow'].includes(input.kind) || Array.isArray(input))
    throw Error('无效的排名请求。')
  const { kind, source, id, version, action, value } = input
  if (action === 'rank') {
    const { order, catalog, after, include } = input
    const allowed = ['kind', 'source', 'action', 'order', 'catalog', 'after', 'include']
    if (
      (source !== 'cloudflare' && (typeof source !== 'string' || !/^[0-9a-f]{16}$/.test(source))) ||
      Object.keys(input).some((key) => !allowed.includes(key)) ||
      !['downloads', 'likes', 'rating'].includes(order) ||
      typeof catalog !== 'string' ||
      !/^[a-f0-9]{64}$/.test(catalog) ||
      (after !== undefined && (typeof after !== 'string' || !cursor.test(after))) ||
      (include !== undefined && (typeof include !== 'string' || !/^[a-f0-9]{1,2500}$/.test(include)))
    )
      throw Error('排行榜参数无效。')
    return {
      rank:
        '?order=' +
        order +
        '&catalog=' +
        catalog +
        '&brief=1' +
        (after ? '&after=' + after : '') +
        (include ? '&include=' + include : ''),
    }
  }
  const list = action === 'list'
  const allowed = list
    ? ['kind', 'source', 'action', 'keys']
    : ['kind', 'source', 'id', 'version', 'action', 'value']
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw Error('意外的排名字段。')
  if (list) {
    const { keys } = input
    if (keys === undefined) return {}
    if (
      !Array.isArray(keys) ||
      keys.length > maxPage ||
      new Set(keys).size !== keys.length ||
      Array.from(keys).some((key) => typeof key !== 'string' || !item.test(key))
    )
      throw Error('每次最多查询 24 个不重复的排名条目。')
    return { keys: [...keys] }
  }
  const { hubCode } = await import('./hub-index.mjs')
  hubCode({ kind, id, version, source })
  if (
    !(
      (action === 'download' && value === true) ||
      (action === 'like' && typeof value === 'boolean') ||
      (action === 'rate' && Number.isInteger(value) && value >= 0 && value <= 5)
    )
  )
    throw Error('评分或操作无效。')
  return { change: { id, version, action, value } }
}

function createStats(dir, sources, send = requestPublic) {
  const responses = new Map()
  // Bound repeated switches between the three lists. A vote invalidates
  // cached pages, even if its remote acknowledgement was interrupted.
  const rankPages = new Map()
  async function ranked(source, kind, query) {
    if (!source.stats) throw Error('当前共享源未启用社区排行榜。')
    const url = source.stats + 'v2/' + kind + query
    const cacheKey = source.id + ':' + url
    const known = rankPages.get(cacheKey)
    if (known && known.until > Date.now()) return known.page
    const token = await identity(dir, source)
    const bytes = await send(url, { token, limit: rankCap, timeout: 7000 })
    if (bytes.byteLength > rankCap) throw Error('排行榜响应过大。')
    const data = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes))
    const { parseHubPart } = await import('./hub-index.mjs')
    if (!Array.isArray(data?.entries) || data.entries.length > maxPage) throw Error('排行榜分页无效。')
    const records = data.entries.filter((e) => typeof e !== 'string')
    const checked = parseHubPart(
      { format: 'ImageStridePage', version: 2, kind, entries: records },
      kind,
      'page',
    )
    let position = 0
    const entries = data.entries.map((e) => (typeof e === 'string' ? e : checked[position++]))
    // Previously delivered first-page records come back as keys only.
    // The renderer resolves them inside the original immutable catalog.
    const keys = entries.map((e) => (typeof e === 'string' ? e : e.id + '.' + e.version))
    const { next } = data
    if (
      Object.keys(data).some((k) => !['entries', 'rows', 'next'].includes(k)) ||
      keys.some((key) => !item.test(key)) ||
      new Set(keys.map((key) => key.split('.')[0])).size !== keys.length ||
      (next !== undefined &&
        (typeof next !== 'string' ||
          !cursor.test(next) ||
          entries.length !== maxPage ||
          query.includes('&after=' + next + '&') ||
          query.endsWith('&after=' + next)))
    )
      throw Error('排行榜分页无效。')
    const rows = rowsFrom({ rows: data.rows }, true, keys)
    const page = { entries, rows, keys, next }
    rankPages.delete(cacheKey)
    rankPages.set(cacheKey, { page, until: Date.now() + 60000 })
    if (rankPages.size > 8) rankPages.delete(rankPages.keys().next().value)
    return page
  }
  let queue = Promise.resolve()
  async function run(input) {
    const { change, keys, rank } = await validate(input)
    const { kind } = input
    const source = await sources.resolve(kind, input.source)
    if (source.id === 'official') return { mode: 'local', rows: {} }
    const scope = scopeId(source) + '-' + kind
    // The public installation identity and item names are scoped to one
    // source. Never send those of a third-party collection to our service.
    const remote = source.stats && !(source.id !== 'cloudflare' && source.stats.startsWith(cloudflare))
    const key = change && change.id + '.' + change.version
    const last = responses.get(scope)
    let visible = !change ? keys : last?.keys && !last.keys.includes(key) ? [key] : last?.keys
    // Retain only the current selection for a subsequent POST. Never mix
    // aggregates from another endpoint or an older page with a local fallback.
    function display(mode, rows, warning) {
      const selected = select(rows, visible)
      // Persist only nonzero local rows, but send an explicit zero when
      // clearing the last interaction so the UI can replace its cached row.
      if (change && mode === 'local' && !Object.hasOwn(selected, key)) selected[key] = fresh()
      responses.delete(scope)
      responses.set(scope, {
        keys: visible,
        endpoint: source.stats,
        scores: mode === 'community' ? selected : undefined,
      })
      if (responses.size > 8) responses.delete(responses.keys().next().value)
      return { mode, rows: selected, ...(warning && { warning }) }
    }
    if (keys?.length === 0) return display(remote ? 'community' : 'local', {})
    const file = path.join(dir, scope + '.json')
    await fs.mkdir(dir, { recursive: true })
    if (rank) {
      if (!remote) throw Error('当前共享源未启用社区排行榜。')
      try {
        const page = await ranked(source, kind, rank)
        visible = page.keys
        return {
          ...display('community', page.rows),
          entries: page.entries,
          ...(page.next && { next: page.next }),
        }
      } catch {
        throw Error('排行榜暂不可用，请刷新共享库后重试。')
      }
    }
    // A successful remote read needs no local history. Load the local file
    // only for writes, disabled statistics or a failed network request.
    let rows
    if (change) {
      rankPages.clear()
      rows = await load(file)
      const row = rows[key] ?? fresh()
      if (change.action === 'download') row.downloads = 1
      if (change.action === 'like') {
        row.liked = change.value
        row.likes = Number(change.value)
      }
      if (change.action === 'rate') {
        row.myRating = row.ratingSum = change.value
        row.ratingCount = Number(row.myRating > 0)
      }
      delete rows[key]
      if (row.downloads || row.likes || row.ratingCount) rows[key] = row
      await persist(file, rows)
    }
    // Unpaged third-party catalogs may still use the on-device sort. An
    // unbounded GET is never made, even when a v2 request is rejected.
    if (!remote || (!change && !keys)) return display('local', rows ?? (await load(file)))
    try {
      const token = await identity(dir, source)
      const endpoint = source.stats + (change ? 'v1/' + kind : 'v2/' + kind + '?items=' + keys.join(','))
      const limit = pageCap
      const result = await send(endpoint, {
        token,
        limit,
        timeout: 6500,
        body: change && JSON.stringify(change),
      })
      if (result.byteLength > limit) throw Error('排名响应过大。')
      const parsed = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(result))
      const scores = change
        ? { ...(last?.endpoint === source.stats ? last.scores : undefined), [key]: rating(parsed.row) }
        : rowsFrom(parsed, true, keys)
      return display('community', scores)
    } catch {
      return display(
        'local',
        rows ?? (await load(file)),
        change ? '社区统计未确认，操作已保存在本机。' : '社区统计暂不可用，当前显示本机记录。',
      )
    }
  }
  // Serialize updates so an import immediately followed by a like cannot
  // overwrite that same local row or accidentally create two identities.
  function execute(input) {
    const task = queue.then(() => run(input))
    queue = task.catch(() => {})
    return task
  }
  execute.invalidate = () => rankPages.clear()
  return execute
}
module.exports = { createStats }
