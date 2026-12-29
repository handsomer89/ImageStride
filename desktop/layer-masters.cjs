'use strict'

const { createHash } = require('node:crypto')
const { DatabaseSync } = require('node:sqlite')
const { Readable } = require('node:stream')
const { pipeline } = require('node:stream/promises')
const { isArrayBuffer, isUint8Array } = require('node:util/types')
const {
  Worker,
  isMainThread,
  isMarkedAsUntransferable,
  parentPort,
  workerData,
} = require('node:worker_threads')
const { createInflate } = require('node:zlib')
const { isPng } = require('./exports.cjs')

const maxBytes = 300 * 1024 * 1024
const digest = (data) => createHash('sha256').update(data).digest('hex')
const validId = (id) => typeof id === 'string' && id.length === 64 && /^[0-9a-f]{64}$/.test(id)
const owners = new Map()

function dimensions(width, height) {
  return (
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width > 0 &&
    height > 0 &&
    width <= 16384 &&
    height <= 16384 &&
    width * height <= 64_000_000
  )
}

// The renderer supplies the lossless output of canvas.toBlob('image/png').
// Validate the exact subarray, including chunk CRCs, before touching SQLite.
function header(data) {
  if (!isPng(data)) throw Error('图层母版 PNG 数据不完整')
  const width = data.readUInt32BE(16),
    height = data.readUInt32BE(20)
  if (!dimensions(width, height)) throw Error('图层母版不能超过 6400 万像素，长边最多 16384 像素')
  if (data[24] !== 8 || ![2, 6].includes(data[25]) || data[26] || data[27] || data[28])
    throw Error('图层母版需要非交错的 8 位 RGB 或 RGBA PNG')
  return { width, height }
}

// A syntactically complete PNG can still contain truncated or overlong deflate
// data. Check the scanline lengths and filter bytes in bounded chunks. Never
// allocate another 4 * width * height raster just to save an existing image.
async function checkPixels(data, { width, height }) {
  const stride = width * (data[25] === 6 ? 4 : 3) + 1
  const expected = stride * height
  let compressed = 0,
    produced = 0
  function* pixels() {
    let started = false,
      finished = false,
      palette = false
    for (let offset = 33; offset < data.length; ) {
      const size = data.readUInt32BE(offset)
      const kind = data.toString('latin1', offset + 4, offset + 8)
      if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(kind)) throw Error()
      if (kind === 'IDAT') {
        if (finished) throw Error()
        started = true
        compressed += size
        if (size) yield data.subarray(offset + 8, offset + 8 + size)
      } else {
        if (started) finished = true
        if (kind === 'PLTE') {
          if (started || palette || !size || size % 3 || size > 768) throw Error()
          palette = true
        } else if (kind !== 'IEND' && (/^[A-Z]/.test(kind) || ['acTL', 'fcTL', 'fdAT'].includes(kind)))
          throw Error()
      }
      offset += 12 + size
    }
  }
  const inflate = createInflate({ chunkSize: 128 * 1024 })
  try {
    await pipeline(Readable.from(pixels(), { objectMode: false }), inflate, async (output) => {
      for await (const chunk of output) {
        if (produced + chunk.length > expected) throw Error()
        for (let i = (stride - (produced % stride)) % stride; i < chunk.length; i += stride)
          if (chunk[i] > 4) throw Error()
        produced += chunk.length
      }
    })
    if (produced !== expected || inflate.bytesWritten !== compressed) throw Error()
  } catch {
    throw Error('图层母版 PNG 像素数据无效')
  }
}

async function writeMaster(db, bytes) {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const size = header(data)
  await checkPixels(data, size)
  const id = digest(data)
  // A repeated adoption is a no-op. Re-adopting verified original bytes can
  // also repair a damaged row without changing anyone's existing reference.
  const put = db.prepare(`
    INSERT INTO layer_masters_v1(id,width,height,png) VALUES(?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET width=excluded.width,height=excluded.height,png=excluded.png
    WHERE width<>excluded.width OR height<>excluded.height OR png<>excluded.png
  `)
  put.run(id, size.width, size.height, data)
  return { id, ...size }
}

function readMaster(db, id) {
  const row = db.prepare('SELECT width,height,png FROM layer_masters_v1 WHERE id=?').get(id)
  if (!row) throw Error('本机图库缺少图层母版')
  const data = Buffer.from(row.png.buffer, row.png.byteOffset, row.png.byteLength)
  const { width, height } = header(data)
  if (row.width !== width || row.height !== height || digest(data) !== id) throw Error('图层母版校验失败')
  return row.png
}

// Only the open native database supplies the filename. The renderer can
// supply bytes or a digest, never a database path or a worker entry point.
const entry = __filename.replace(/([\\/])app\.asar(?=[\\/])/, '$1app.asar.unpacked')
function isolated(file, value) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(entry, {
      workerData: { task: 'layer-master-v1', file, value },
      transferList: isUint8Array(value) ? [value.buffer] : [],
    })
    let result
    worker.once('message', (message) => {
      result = message
    })
    worker.once('error', () => {
      result = { error: '图层母版处理线程出错' }
    })
    worker.once('exit', (code) => {
      if (code === 0 && result?.value) resolve(result.value)
      else reject(Error(result?.error || '图层母版处理线程意外退出'))
    })
  })
}

async function processMaster({ file, value }) {
  const write = isUint8Array(value)
  const db = new DatabaseSync(file, { readOnly: !write, timeout: 5000 })
  try {
    if (!write) return readMaster(db, value)
    db.exec('PRAGMA synchronous=FULL')
    return await writeMaster(db, value)
  } finally {
    db.close()
  }
}
if (!isMainThread && workerData?.task === 'layer-master-v1') {
  processMaster(workerData)
    .then((value) => parentPort.postMessage({ value }, isUint8Array(value) ? [value.buffer] : []))
    .catch((error) => parentPort.postMessage({ error: error.message || '图层母版读写失败' }))
}

function createLayerMasters(db, readManifest, canSweep) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS layer_masters_v1 (
      id TEXT NOT NULL PRIMARY KEY CHECK (length(id)=64 AND id NOT GLOB '*[^0-9a-f]*'),
      width INTEGER NOT NULL CHECK (width BETWEEN 1 AND 16384),
      height INTEGER NOT NULL CHECK (height BETWEEN 1 AND 16384 AND width*height<=64000000),
      png BLOB NOT NULL CHECK (length(png) BETWEEN 45 AND ${maxBytes})
    ) STRICT;
  `)
  const info = db.prepare('SELECT width,height FROM layer_masters_v1 WHERE id=?')
  const file = db.location?.()
  let closed = false
  let pending = 0
  let tail = Promise.resolve()
  // Serialize large SQLite writes with IPC catalog saves without blocking
  // Electron's event loop. A failed upload cannot poison the next save.
  function enqueue(task) {
    if (closed) return Promise.reject(Error('图库已经关闭'))
    pending++
    const work = tail.then(task).finally(() => {
      pending--
    })
    tail = work.then(
      () => {},
      () => {},
    )
    return work
  }
  async function store(png, fromIPC = false) {
    if (closed) throw Error('图库已经关闭')
    if (!isUint8Array(png) || png.byteLength < 45 || png.byteLength > maxBytes)
      throw Error('图层母版需要 300 MiB 以内的 PNG 字节')
    // Electron already privately cloned the renderer's bytes. Only transfer
    // an entire owned buffer; snapshot subarrays and direct catalog inputs.
    const owned =
      fromIPC &&
      isArrayBuffer(png.buffer) &&
      png.byteLength === png.buffer.byteLength &&
      !isMarkedAsUntransferable(png.buffer)
    const bytes = owned ? png : new Uint8Array(png)
    return enqueue(() => (file ? isolated(file, bytes) : writeMaster(db, bytes)))
  }
  async function load(id) {
    if (!validId(id)) throw Error('图层母版引用无效')
    return enqueue(() => (file ? isolated(file, id) : readMaster(db, id)))
  }

  // Check references against metadata only. Each catalog save includes the
  // small layer.src preview via edit_assets, never the full-size BLOB.
  function check(library) {
    if (!Array.isArray(library?.projects) || !library.projects.some((p) => p.id === library.active))
      throw Error('项目无效')
    const seen = new Map()
    function checkImage(image) {
      const ref = image?.master
      if (ref === undefined) return
      if (
        !ref ||
        typeof ref !== 'object' ||
        Array.isArray(ref) ||
        Object.keys(ref).length !== 3 ||
        !validId(ref.id) ||
        !dimensions(ref.width, ref.height)
      )
        throw Error('图层母版引用无效')
      const row = seen.get(ref.id) ?? info.get(ref.id)
      if (!row || row.width !== ref.width || row.height !== ref.height)
        throw Error('本机图库缺少图层母版或尺寸不符')
      seen.set(ref.id, row)
    }
    for (const project of library.projects) {
      if (!Array.isArray(project.photos)) throw Error('项目照片列表无效')
      for (const photo of project.photos) {
        // Include hidden layers and inactive background modes. Their pixels
        // are still needed when the user makes the effect visible again.
        checkImage(photo.edit?.background?.image)
        const layers = photo.edit?.layers
        if (layers === undefined) continue
        if (!Array.isArray(layers)) throw Error('项目图层列表无效')
        for (const layer of layers) {
          if (layer.master === undefined) continue
          if (layer.kind !== 'image' || typeof layer.src !== 'string' || !layer.src)
            throw Error('图层母版引用无效')
          checkImage(layer)
        }
      }
    }
    return seen
  }

  // History, clipboard copies, in-flight generation and exports can refer to
  // masters absent from the latest save. Sweep only between editor sessions.
  // Use the last durable catalog, including inactive and trashed projects.
  function sweep() {
    try {
      if (canSweep && !canSweep()) return
      if (!db.prepare('SELECT 1 FROM layer_masters_v1 LIMIT 1').get()) return
      db.exec('BEGIN IMMEDIATE')
      const saved = readManifest ? readManifest() : require('./catalog-rows.cjs').readCatalog(db)?.library
      const live = saved ? check(saved) : new Map()
      const remove = db.prepare('DELETE FROM layer_masters_v1 WHERE id=?')
      for (const { id } of db.prepare('SELECT id FROM layer_masters_v1').all())
        if (!live.has(id)) remove.run(id)
      db.exec('COMMIT')
    } catch {
      // Invalid catalogs, I/O failures and writer contention must not erase
      // a recoverable master or prevent an otherwise valid library opening.
      if (db.isTransaction) db.exec('ROLLBACK')
    }
  }

  // Electron admits one process per profile. Also handle overlapping library
  // handles in a process without collecting another live handle's undo data.
  const key = file ? (process.platform === 'win32' ? file.toLowerCase() : file) : db
  if (!owners.has(key)) sweep()
  owners.set(key, (owners.get(key) ?? 0) + 1)
  function release() {
    const remaining = owners.get(key) - 1
    if (remaining) owners.set(key, remaining)
    else {
      owners.delete(key)
      sweep()
    }
  }
  function close() {
    closed = true
    if (pending) return tail.then(release)
    release()
  }
  return { store, load, check, close, enqueue }
}

module.exports = { createLayerMasters }
