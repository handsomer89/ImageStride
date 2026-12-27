'use strict'

const { openModel, dispose } = require('../../models/transport.cjs')

// A click approves the remaining model bytes per component. Do not spend
// the unused portion of another file on a failed hash or a lost breakpoint.
function approval(ids, rows, states, approved) {
  const limits = new Map()
  if (approved === undefined) {
    // Main-process callers without an IPC quote use their last snapshot.
    for (const id of ids) {
      const { state, received } = states.get(id)
      if (state === 'missing' || state === 'error') limits.set(id, rows.get(id).bytes - received)
    }
  } else {
    if (!approved || typeof approved !== 'object' || Array.isArray(approved))
      throw Error('请重新确认模型下载量')
    for (const [id, bytes] of Object.entries(approved)) {
      if (!ids.includes(id) || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > rows.get(id).bytes)
        throw Error('请重新确认模型下载量')
      limits.set(id, bytes)
    }
  }
  return limits
}

// Keep the store's source order, redirect checks, timeouts and abort handling.
// Its default policy can retry a damaged prefix from zero. Qwen transfers
// must stop instead when that retry would exceed this click's byte limit.
function limitedTransfer(row, limit, transport) {
  let left = limit
  const transfer = { restart: false, blocked: false, request }
  function refuse() {
    transfer.blocked = true
    throw Error('请重新确认模型下载量')
  }
  async function request(url, { headers, proxy, signal }) {
    const source = row.sources.find((s) => new URL(s.url).href === url)
    const offset = headers.range ? Number(/^bytes=(\d+)-$/.exec(headers.range)?.[1]) : 0
    if (!source || !Number.isSafeInteger(offset) || offset >= row.bytes || row.bytes - offset > left) refuse()
    const response = await openModel(source, { offset, proxy, signal, transport })
    const { status, body, header } = response
    // A server may ignore Range. Preserve the prefix for the next mirror.
    if (offset && row.bytes > left && (status === 416 || status === 200)) {
      dispose(body)
      transfer.restart = true
      refuse()
    }
    if (status === 206) {
      transfer.restart = false
      transfer.blocked = false
    }
    return {
      status,
      headers: { get: header },
      body: {
        destroy: () => dispose(body),
        async *[Symbol.asyncIterator]() {
          for await (const chunk of body) {
            if (!(chunk instanceof Uint8Array) || chunk.byteLength > left) refuse()
            left -= chunk.byteLength
            yield chunk
          }
        },
      },
    }
  }
  return transfer
}

module.exports = { approval, limitedTransfer }
