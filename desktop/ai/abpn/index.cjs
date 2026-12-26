// Fixed ONNX operators + ranges into the original float32 checkpoint.
// No pickle interpreter, archive extraction, downloaded graph or dynamic code.
const { createHash } = require('node:crypto')
const { definition } = require('../../models/manifest.cjs')

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}
function build(data, template, id = 'abpn') {
  const model = definition(id)
  if (!Buffer.isBuffer(data) || data.length !== model.bytes || sha256(data) !== model.sha256)
    throw Error('未知的祛瑕权重')
  const graph = Buffer.alloc(template.size)
  let cursor = 0
  for (const [header, start, size] of template.pieces) {
    cursor += Buffer.from(header, 'base64').copy(graph, cursor)
    cursor += data.copy(graph, cursor, start, start + size)
  }
  cursor += Buffer.from(template.end, 'base64').copy(graph, cursor)
  if (cursor !== graph.length || sha256(graph) !== template.sha256) throw Error('祛瑕计算图完整性校验未通过')
  return graph
}
module.exports = {
  buildSmoothing: (bytes) => build(bytes, require('./smooth.json'), 'smooth'),
  buildDetector: (bytes) => build(bytes, require('./detect.json')),
  buildRepair: (bytes) => build(bytes, require('./repair.json')),
}
