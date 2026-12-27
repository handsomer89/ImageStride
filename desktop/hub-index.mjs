// Shared by Electron before caching and the renderer before displaying any library entry.
const prefix = { preset: 'P', workflow: 'W', model: 'M' }
const idPattern = /^[a-z][a-z0-9-]{0,47}$/
const digestPattern = /^[a-f0-9]{64}$/
export function hubCode({ kind, id, version, source }) {
  if (
    typeof kind !== 'string' ||
    !Object.hasOwn(prefix, kind) ||
    typeof id !== 'string' ||
    !idPattern.test(id) ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    version > 999999
  )
    throw Error('共享条目标识无效。')
  const result = ['IS2', prefix[kind], id, version].join('.')
  if (source === undefined || source === 'official' || (source === 'cloudflare' && kind !== 'model'))
    return result
  if (kind === 'model' || typeof source !== 'string' || !/^[0-9a-f]{16}$/.test(source))
    throw Error('共享库来源无效。')
  return result + '.' + source
}

function label(value, max) {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    value.length <= max &&
    !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value)
  )
}

const maxEntries = 10000
export const pageSize = 24
const categoryLabel = (value) =>
  label(value, 20) && value === value.trim() && !/[<>\\/:|?*"\x7f-\x9f]|\bwww\./i.test(value)
const digest = (value) => typeof value === 'string' && digestPattern.test(value)

export function parseHubIndex(text, kind) {
  if (text.length > 16 * 1024 * 1024) throw Error('共享索引过大。')
  const root = JSON.parse(text)
  if (
    !root ||
    root.format !== 'ImageStrideHub' ||
    root.version !== 1 ||
    root.kind !== kind ||
    !Array.isArray(root.entries) ||
    root.entries.length > maxEntries
  )
    throw Error('共享库版本或类型不匹配。')
  return parseRows(root.entries, kind)
}

function parseRows(rows, kind, mode = 'legacy') {
  const ids = new Set()
  return rows.map((row) => {
    if (
      !row ||
      typeof row !== 'object' ||
      typeof row.id !== 'string' ||
      !label(row.title, 80) ||
      !categoryLabel(row.category) ||
      !label(row.description, 512) ||
      !label(row.author, 64) ||
      !Array.isArray(row.tags) ||
      row.tags.length > 20 ||
      !row.tags.every((t) => label(t, 32)) ||
      (row.previewSha256 !== undefined && !digest(row.previewSha256)) ||
      (mode === 'page' &&
        (row.beforeSha256 !== undefined || row.afterSha256 !== undefined) &&
        (!row.previewSha256 || !digest(row.beforeSha256) || !digest(row.afterSha256))) ||
      (kind === 'model' ? !row.modelId || row.modelId !== row.id : mode !== 'search' && !digest(row.sha256))
    )
      throw Error('共享库条目格式错误。')
    // No URL, command, model source or filename from a remote entry may enter the bridge.
    const { id, version, title, author, category, description, tags, sha256, modelId, previewSha256 } = row
    const entry = {
      kind,
      id,
      version,
      title,
      author,
      category,
      description,
      tags,
      previewSha256,
      ...(mode === 'page' && row.beforeSha256
        ? { beforeSha256: row.beforeSha256, afterSha256: row.afterSha256 }
        : {}),
      ...(kind === 'model' ? { modelId } : { sha256 }),
    }
    const code = hubCode(entry)
    if (ids.has(code)) throw Error('共享库有重复版本。')
    ids.add(code)
    return entry
  })
}

// Executable fields, external links and filesystem names cannot enter the bridge.
// The compact search table only supplies labels. A page supplies resource hashes.
export function parseHubPart(root, kind, part) {
  const format = { start: 'ImageStrideDirectory', page: 'ImageStridePage', search: 'ImageStrideSearch' }
  if (
    (kind !== 'preset' && kind !== 'workflow') ||
    !Object.hasOwn(format, part) ||
    !root ||
    root.kind !== kind ||
    root.version !== 2 ||
    root.format !== format[part]
  )
    throw Error('共享库分页版本或类型不匹配。')
  if (part === 'start') {
    const { total, count, first, categories, more, search } = root
    if (
      !Number.isSafeInteger(total) ||
      !Number.isSafeInteger(count) ||
      total < 0 ||
      total > count ||
      count > maxEntries ||
      (!total && count) ||
      !Array.isArray(first) ||
      first.length !== Math.min(count, pageSize) ||
      !Array.isArray(categories) ||
      categories.length > total ||
      (total && !categories.length) ||
      !categories.every(categoryLabel) ||
      new Set(categories).size !== categories.length ||
      !digest(search) ||
      !Array.isArray(more) ||
      more.length !== Math.max(0, Math.ceil(count / pageSize) - 1) ||
      !more.every(digest) ||
      new Set(more).size !== more.length
    )
      throw Error('共享库分页目录无效。')
    return { first: parseRows(first, kind, 'page'), total, count, categories, more, search }
  }
  const { entries } = root
  if (!Array.isArray(entries) || entries.length > (part === 'page' ? pageSize : maxEntries))
    throw Error('共享库分页大小无效。')
  if (part === 'page') return parseRows(entries, kind, 'page')
  return parseRows(
    entries.map((row) => {
      if (!Array.isArray(row) || row.length !== 7) throw Error('共享库检索表格式错误。')
      const [id, version, title, category, author, tags, description] = row
      return { id, version, title, category, author, tags, description }
    }),
    kind,
    'search',
  )
}
