'use strict'

const { randomUUID } = require('node:crypto')
const { isThumbnailURL, thumbnailBase } = require('./thumbnail-url.mjs')

// importPhoto encodes the longest side at 340 px. Even a full RGBA thumbnail
// with incompressible pixels fits comfortably within 1 MiB of base64 text.
const maxSize = 1024 * 1024
const dimensions = (w, h) => w > 0 && h > 0 && w <= 340 && h <= 340
function boundedJPEG(bytes) {
  if (
    bytes.length < 12 ||
    bytes.readUInt16BE(0) !== 0xffd8 ||
    bytes.readUInt16BE(bytes.length - 2) !== 0xffd9
  ) return false
  // Canvas JPEGs use a standard baseline or progressive frame. Inspect the
  // declared dimensions before handing the compressed bytes to Chromium.
  for (let i = 2; i + 4 <= bytes.length; ) {
    if (bytes[i++] !== 0xff) return false
    const tag = bytes[i++]
    if (tag === 0xda || tag === 0xd9) return false
    const size = bytes.readUInt16BE(i)
    if (size < 2 || i + size > bytes.length) return false
    if (tag === 0xc0 || tag === 0xc2)
      return size >= 8 && dimensions(bytes.readUInt16BE(i + 5), bytes.readUInt16BE(i + 3))
    i += size
  }
  return false
}
function decode(value) {
  const match = /^data:image\/(jpeg|png);base64,/.exec(value)
  if (!match) return
  const encoded = value.slice(match[0].length)
  if (encoded.length % 4 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(encoded)) return
  const data = Buffer.from(encoded, 'base64')
  if (match[1] === 'png') {
    if (
      data.length < 33 ||
      data.toString('hex', 0, 16) !== '89504e470d0a1a0a0000000d49484452' ||
      !dimensions(data.readUInt32BE(16), data.readUInt32BE(20))
    ) return
  } else if (!boundedJPEG(data)) return
  return { data, type: 'image/' + match[1] }
}

function createThumbnails(db) {
  // octet_length reads the stored byte count, avoiding the overflow pages
  // containing the actual photo thumbnails when opening the editor.
  const available = db.prepare('SELECT id FROM photos WHERE octet_length(thumbnail) BETWEEN 1 AND ?')
  const get = db.prepare('SELECT thumbnail FROM photos WHERE id=? AND octet_length(thumbnail) BETWEEN 1 AND ?')
  const insert = db.prepare('INSERT INTO photos(id,original,thumbnail) VALUES(?,?,?)')
  const clone = db.prepare(
    'INSERT INTO photos(id,original,thumbnail) SELECT ?,original,thumbnail FROM photos WHERE id=?',
  )
  const recent = new Map()
  let bytes = 0
  let urls = new Map()
  const owners = new Map()
  function forget(url) {
    const entry = recent.get(url)
    if (entry) bytes -= entry.data.length
    recent.delete(url)
  }
  // A copy shares its source's session URL. While any such photo survives,
  // serve the identical pixels from a live row. Never keep a deleted row alive.
  function bind(next) {
    urls = next
    owners.clear()
    for (const [id, url] of urls) owners.set(url, id)
    for (const url of recent.keys()) if (!owners.has(url)) forget(url)
  }
  function attach(library) {
    const ids = new Set()
    for (const { id } of available.iterate(maxSize)) ids.add(id)
    const next = new Map()
    for (const project of library.projects)
      for (const photo of project.photos) {
        if (!ids.delete(photo.id)) throw Error('项目中的缩略图记录不完整')
        photo.thumb = urls.get(photo.id) ?? thumbnailBase + randomUUID()
        next.set(photo.id, photo.thumb)
      }
    bind(next)
  }
  function read(url) {
    if (!isThumbnailURL(url)) return
    const id = owners.get(url)
    if (!id) return
    let image = recent.get(url)
    if (image) recent.delete(url)
    else {
      image = decode(get.get(id, maxSize)?.thumbnail)
      if (!image) return
      bytes += image.data.length
    }
    recent.set(url, image)
    while (recent.size > 64 || bytes > 4 * 1024 * 1024) forget(recent.keys().next().value)
    return image
  }
  // 'source' is the main process's copy registration, never photo.copyOf.
  // Record aliases separately until the surrounding catalog transaction commits.
  function add(id, original, thumb, source, aliases) {
    if (source && isThumbnailURL(thumb)) {
      if (thumb !== (aliases.get(source) ?? urls.get(source)) || !clone.run(id, source).changes)
        throw Error('虚拟副本的缩略图引用无效')
      aliases.set(id, thumb)
      return
    }
    if (
      typeof thumb !== 'string' ||
      thumb.length > maxSize ||
      !/^data:image\/(jpeg|png);base64,[a-zA-Z0-9+/]+={0,2}$/.test(thumb)
    )
      throw Error('缩略图无效')
    insert.run(id, original, thumb)
  }
  function committed(kept, aliases) {
    let changed = aliases.size > 0
    for (const id of urls.keys()) {
      if (kept.has(id)) continue
      urls.delete(id)
      changed = true
    }
    if (!changed) return
    for (const [id, url] of aliases) urls.set(id, url)
    bind(urls)
  }
  return { attach, read, add, committed, clear: () => bind(new Map()) }
}
module.exports = { createThumbnails, decode }
