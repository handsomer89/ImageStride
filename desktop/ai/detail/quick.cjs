'use strict'

const { createHash } = require('node:crypto')
const graph = require('./quick.json')

function digest(data) {
  return createHash('sha256').update(data).digest('hex')
}

// The public training file is a PyTorch archive with optimizer state.
// Never interpret it, unpack it or load downloaded code. Copy the 28 pinned
// uncompressed ranges into a local graph and verify the fully assembled bytes.
function buildQuick(checkpoint) {
  if (
    !Buffer.isBuffer(checkpoint) ||
    checkpoint.length !== graph.bytes ||
    digest(checkpoint) !== graph.source
  )
    throw Error('轻量超清模型文件校验失败')
  const wire = Buffer.alloc(graph.size)
  let cursor = 0
  for (const [head, offset, size] of graph.pieces) {
    cursor += Buffer.from(head, 'base64').copy(wire, cursor)
    cursor += checkpoint.copy(wire, cursor, offset, offset + size)
  }
  cursor += Buffer.from(graph.end, 'base64').copy(wire, cursor)
  if (cursor !== wire.length || digest(wire) !== graph.sha256) throw Error('轻量超清计算图校验失败')
  return wire
}

module.exports = { buildQuick }
