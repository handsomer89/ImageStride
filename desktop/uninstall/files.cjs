'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { token: stamp } = require('../generation/weights/files.cjs')

function ensure(test) {
  if (!test) throw Error('Unconfirmed ImageStride file')
}

function inspect(file, folder = false) {
  const info = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false })
  if (!info) return
  ensure(folder ? info.isDirectory() : info.isFile() && info.nlink === 1n)
  ensure(!path.relative(file, fs.realpathSync.native(file)))
  return info
}

function names(dir) {
  return inspect(dir, true) ? fs.readdirSync(dir) : []
}

function removeEmpty(dir) {
  if (!inspect(dir, true)) return
  try { fs.rmdirSync(dir) } catch (error) {
    if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error
  }
}

function header(file, length) {
  const data = Buffer.alloc(length)
  const fd = fs.openSync(file, 'r')
  try {
    return data.subarray(0, fs.readSync(fd, data))
  } finally {
    fs.closeSync(fd)
  }
}

function remove(file, info) {
  ensure(stamp(inspect(file)) === stamp(info))
  fs.unlinkSync(file)
}

function discard(file, valid) {
  const info = inspect(file)
  if (info && valid(info)) remove(file, info)
}

function discardJSON(file, valid) {
  discard(file, info => info.size <= 2n ** 21n && valid(JSON.parse(fs.readFileSync(file, 'utf8'))))
}

module.exports = { ensure, stamp, inspect, names, header, remove, removeEmpty, discard, discardJSON }
