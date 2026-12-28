'use strict'
const { createHash } = require('node:crypto')
const { execFile, spawn } = require('node:child_process')
const { promisify } = require('node:util')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { helper, verify } = require('./install.cjs')

// The pinned application binary loads a private ORT and system-installed
// driver/toolkit only. No user-specified executables, PATH, loader overrides
// or GPU ordinals from renderer messages are accepted.
function options() {
  const root = process.env.SystemRoot
  const temp = tmpdir()
  return {
    windowsHide: true,
    cwd: process.platform === 'win32' ? path.join(root, 'System32') : '/',
    env: {
      ...(process.platform === 'win32'
        ? { SystemRoot: root, WINDIR: root, TEMP: temp, TMP: temp }
        : { LD_LIBRARY_PATH: '/usr/local/cuda/lib64:/usr/local/cuda-13/lib64' }),
      ORT_DISABLE_TELEMETRY: '1',
    },
  }
}
function args(library, device, threads = 1, compact = false) {
  return [library, String(device), String(threads), String(process.pid), compact ? '1' : '0']
}

async function probe(library) {
  const { stdout } = await promisify(execFile)(helper, args(library ?? helper, library ? 'probe' : 'driver'),
    { ...options(), timeout: 12000, maxBuffer: 32768 })
  return parseDevices(stdout)
}
function parseDevices(stdout) {
  const list = []
  for (const line of stdout.trim().split(/\r?\n/)) {
    const match = /^(\d{1,2}) (\d{5}) (\d{1,14}) ([ -~]{1,127})$/.exec(line)
    if (!match) return []
    const [, ordinal, driver, bytes, gpu] = match
    const deviceId = Number(ordinal)
    if (deviceId >= 32 || +driver < 13000 || !+bytes || list.some((x) => x.deviceId === deviceId)) return []
    const model = createHash('sha256').update(gpu + '/' + bytes).digest('hex').slice(0, 16)
    const index = list.filter((item) => item.key.startsWith('cuda-' + model + '-')).length
    list.push({ provider: 'cuda', key: 'cuda-' + model + '-' + index, deviceId, vendor: 'nvidia', driver, gpu,
      vramGiB: +bytes / 2 ** 30, sharedGiB: 0 })
  }
  return list.sort((a, b) => b.vramGiB - a.vramGiB || a.deviceId - b.deviceId)
}

// All clients are serialized by the existing inference queue. The small
// protocol intentionally supports only dense float32 tensors.
function check(test) {
  if (!test) throw Error('ORT session unavailable')
}
function elements(dims) {
  check(dims.length <= 8 && dims.every((x) => Number.isSafeInteger(x) && x > 0))
  const n = dims.reduce((a, b) => a * b, 1)
  check(n <= 2 ** 27)
  return n
}
function header(...words) {
  return Buffer.from(new Uint32Array(words).buffer)
}
let retiring
async function openSession(library, device, threads, model, compact) {
  if (retiring) check(await retiring)
  check(device === 'cpu' || (Number.isInteger(device) && device >= 0 && device < 32))
  const child = spawn(helper, args(library, device, threads, compact), {
    ...options(), stdio: ['pipe', 'pipe', 'ignore'],
  })
  let done = false, closing
  child.once('exit', () => { done = true })
  const release = () => {
    if (done || closing) return closing
    const gate = Promise.withResolvers()
    closing = retiring = gate.promise
    const timer = setTimeout(() => gate.resolve(false), 2000)
    function retired() {
      clearTimeout(timer)
      if (retiring === closing) retiring = undefined
      gate.resolve(true)
    }
    child.once('close', retired)
    child.stdin.destroy()
    child.stdout.destroy()
    child.kill()
    if (!child.pid) retired()
    return closing
  }
  child.on('error', () => child.stdout.destroy())
  child.stdin.on('error', release)
  const source = child.stdout[Symbol.asyncIterator]()
  let buffer = Buffer.alloc(0)
  async function read(n) {
    const target = Buffer.allocUnsafeSlow(n)
    let copied = 0
    while (copied < n) {
      if (!buffer.length) {
        const chunk = await source.next()
        check(!chunk.done)
        buffer = chunk.value
      }
      const amount = buffer.copy(target, copied)
      buffer = buffer.subarray(amount)
      copied += amount
    }
    return target
  }
  async function names() {
    const count = (await read(4)).readUInt32LE()
    check(count > 0 && count <= 64)
    const items = []
    for (let i = 0; i < count; ++i) {
      const size = (await read(4)).readUInt32LE()
      check(size > 0 && size <= 256)
      items.push((await read(size)).toString())
    }
    return items
  }
  try {
    child.stdin.write(header(model.byteLength))
    child.stdin.write(model)
    const inputNames = await names()
    const outputNames = await names()
    return {
      inputNames, outputNames, release,
      residentMiB: (await read(4)).readUInt32LE(),
      async run(feeds) {
        check(child.exitCode === null && !child.stdin.destroyed)
        for (const name of inputNames) {
          const { dims, data } = feeds[name]
          check(data instanceof Float32Array && data.length === elements(dims))
          child.stdin.write(header(dims.length, ...dims))
          child.stdin.write(Buffer.from(data.buffer, data.byteOffset, data.byteLength))
        }
        const output = Object.create(null)
        for (const name of outputNames) {
          const rank = (await read(4)).readUInt32LE()
          check(rank <= 8)
          const dims = Array.from(new Uint32Array((await read(4 * rank)).buffer))
          const data = new Float32Array((await read(4 * elements(dims))).buffer)
          output[name] = { type: 'float32', dims, data }
        }
        this.residentMiB = (await read(4)).readUInt32LE()
        return output
      },
    }
  } catch (error) {
    await release()
    throw error
  }
}

async function cudaSession(directory, deviceId, threads, model, compact) {
  check(Number.isInteger(deviceId))
  return openSession(await verify(directory), deviceId, threads, model, compact)
}
module.exports = { probe, parseDevices, openSession, cudaSession }
