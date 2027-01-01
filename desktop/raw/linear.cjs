'use strict'

const { maxLinearBytes } = require('./linear-limit.mjs')

const { stat } = require('node:fs/promises')
const { checkFbdd } = require('./camera.cjs')

// Both native and WASM use the catalogue's authorized source and one queue.
async function readPrecisionRaw(catalog, id, { fbdd = 0, recover = false, signal } = {}) {
  signal?.throwIfAborted()
  checkFbdd(fbdd)
  if (typeof recover !== 'boolean') throw TypeError('高光设置无效')
  return catalog.readRawLinear(id, { fbdd, recover, signal })
}

// Passing a large ArrayBuffer directly to Response copies the complete frame.
// A pulled stream keeps a single backing store until Electron has drained it.
function frameResponse({ data, ...metadata }, revision) {
  const { width, height } = metadata
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
    width > 65535 || height > 65535 || width * height * 6 > maxLinearBytes ||
    !(data instanceof ArrayBuffer) || data.byteLength !== width * height * 6)
    throw Error('RAW 线性数据与请求不符')
  let offset = 0
  const body = new ReadableStream({
    pull(controller) {
      const length = Math.min(data.byteLength - offset, 1024 * 1024)
      controller.enqueue(new Uint8Array(data, offset, length))
      offset += length
      if (offset === data.byteLength) controller.close()
    },
  })
  return new Response(body, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(data.byteLength),
      'Cache-Control': 'no-store',
      'X-ImageStride-Frame': JSON.stringify(metadata),
      ...(revision && { 'X-ImageStride-Revision': revision }),
    },
  })
}

// Revalidate a resident frame without decoding it or revealing the source path.
async function linearRevision(catalog, id) {
  const file = catalog.original(id)
  const info = await stat(file, { bigint: true })
  if (!info.isFile() || file !== catalog.original(id)) throw Error('原片不可读')
  return require('node:crypto').createHash('sha256')
    .update(JSON.stringify([file, info.dev, info.ino, info.ctimeNs, info.mtimeNs, info.size].map(String)))
    .digest('hex')
}
module.exports = { readPrecisionRaw, frameResponse, linearRevision }
