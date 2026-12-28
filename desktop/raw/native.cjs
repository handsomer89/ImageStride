'use strict'

const { spawn } = require('node:child_process')
const { access, open } = require('node:fs/promises')
const { constants } = require('node:fs')
const { nativeVersion, wasmVersion, pngVariant } = require('./variant.cjs')
const { availableParallelism, freemem, totalmem } = require('node:os')
const { dirname, join } = require('node:path')
const { cameraSummary } = require('./camera.cjs')

const { maxLinearBytes } = require('./linear-limit.mjs')
const { rawTarget } = require('./target.cjs')
const target = rawTarget()
function nativePath(compare = false) {
  if (!target) return
  // In Electron this worker lives in resources/app.asar.unpacked/desktop/raw.
  // Never search PATH, a project directory or userData for an executable.
  const root = join(__dirname, '..', '..')
  if (root.endsWith('app.asar.unpacked') || root.endsWith('app.asar'))
    return join(dirname(root), 'native-raw', target.id, target.binary)
  return join(root, '.cache', 'native-raw', compare ? 'compare-wasm' : '', target.id, target.binary)
}

// A cache lookup must not launch the helper. The worker independently
// reports which decoder actually succeeded, including runtime failures.
async function expectedRawVariant(fbdd, recover) {
  const file = nativePath()
  if (file) {
    try {
      await access(file, constants.X_OK)
      for (const lib of target.libraries) await access(join(dirname(file), lib))
      return pngVariant('libraw-native', nativeVersion, fbdd, recover)
    } catch {}
  }
  return pngVariant('libraw-wasm', wasmVersion, fbdd, recover, true)
}

function threadCount(thumbnail, cpus = availableParallelism(), free = freemem(), ram = totalmem()) {
  if (thumbnail || free < 1024 ** 3) return 1
  const cap = ram < 8 * 1024 ** 3 || free < 3 * 1024 ** 3 ? 2 : 4
  return Math.min(cap, Math.max(1, cpus))
}

function invalid() {
  return Error('RAW 输出像素格式不支持')
}

// ISR1, fixed-size little-endian header. Treat even a successful exit as
// untrusted until the dimensions, variant and *exact* byte count agree.
function parseHeader(h, { mode, fbdd, recover, threads, compare }) {
  const width = h.readUInt32LE(16)
  const height = h.readUInt32LE(20)
  const colors = h.readUInt32LE(24)
  const bits = h.readUInt32LE(28)
  const stride = h.readUInt32LE(32)
  const bytes = h.readUInt32LE(36)
  const version = compare ? wasmVersion : nativeVersion
  if (h.toString('latin1', 0, 4) !== 'ISR1' || h[4] !== mode.charCodeAt(0) ||
      h[5] !== fbdd || h[6] !== Number(recover) || h[7] > 1 ||
      h.readUInt32LE(8) !== (compare ? 0x1601 : 0x1603) || h.readUInt32LE(12) !== threads ||
      !width || !height || width > 65535 || height > 65535 ||
      width * height > (mode === 't' ? 16_000_000 : 160_000_000) ||
      (colors !== 3 && (mode !== 'p' || colors !== 1)) || bits !== (mode === 'l' || recover ? 16 : 8) ||
      (mode === 'l' && bytes > maxLinearBytes) || stride !== width * colors * (bits / 8) || bytes !== stride * height) throw invalid()

  const camera = cameraSummary({
    getIParams: () => ({
      make: h.toString('utf8', 64, 128), model: h.toString('utf8', 128, 192),
    }),
    getImgOther: () => ({
      iso_speed: h.readFloatLE(40), focal_len: h.readFloatLE(44),
      shutter: h.readFloatLE(48), aperture: h.readFloatLE(52),
    }),
  })
  return {
    width, height, colors, bits, stride, version,
    camera: { ...camera, bayer: Boolean(h[7]) },
    data: Buffer.allocUnsafeSlow(bytes),
  }
}

// No concatenation of a frame's worth of chunks. The independent backing
// store is transferable to the consumer without a second full-frame copy.
function frameReader(request) {
  const header = Buffer.alloc(192)
  let received = 0
  let frame
  return {
    write(chunk) {
      let offset = 0
      if (!frame) {
        offset = chunk.copy(header, received)
        received += offset
        if (received < header.length) return
        frame = parseHeader(header, request)
        received = 0
      }
      if (chunk.length - offset > frame.data.length - received) throw invalid()
      received += chunk.copy(frame.data, received, offset)
    },
    finish() {
      if (!frame || received !== frame.data.length) throw invalid()
      return frame
    },
  }
}

async function nativeBitmap({ file, thumbnail, linear, fbdd, recover, compare = false }, signal) {
  const executable = nativePath(compare)
  if (!executable) throw invalid()
  // Avoid a loader error dialog or resolving an unrelated OpenMP DLL if
  // the installed copy has been removed.
  for (const lib of target.libraries) await access(join(dirname(executable), lib))
  const mode = thumbnail ? 't' : linear ? 'l' : 'p'
  const threads = threadCount(thumbnail)
  const reader = frameReader({ mode, fbdd, recover, threads, compare })
  const input = await open(file, 'r')
  try {
    signal.throwIfAborted()
    return await new Promise((resolve, reject) => {
      const child = spawn(executable, [mode, String(fbdd), String(+recover), String(threads)], {
        stdio: [input.fd, 'pipe', 'ignore'],
        cwd: dirname(executable),
        windowsHide: true,
        timeout: 120_000,
        killSignal: 'SIGKILL',
      })
      let failure
      function stop() {
        child.kill('SIGKILL')
      }
      function fail(error) {
        failure = error
        stop()
      }
      signal.addEventListener('abort', stop, { once: true })
      child.once('error', (error) => { failure = error })
      child.stdout.once('error', fail)
      child.stdout.on('data', (chunk) => {
        if (failure || signal.aborted) return
        try {
          reader.write(chunk)
        } catch (error) {
          fail(error)
        }
      })
      // Wait for shutdown and all pipe data before another full job starts.
      child.once('close', (code) => {
        signal.removeEventListener('abort', stop)
        if (signal.aborted || failure) return reject(signal.reason || failure)
        if (code === 4 && thumbnail) return resolve({ fallback: true })
        if (code !== 0) {
          // Native Status values (main.cpp) are ordinary decode failures.
          // A signal or an unknown exit status indicates an abnormal exit.
          const status = [null, 'EINVAL', 'ERR_UNSUPPORTED', 'LibRawError', 'ERR_INVALID_DATA', 'EIO']
          const reason = child.killed ? 'TimeoutError' : status[code] ?? 'ERR_CHILD_PROCESS_EXITED'
          return reject(Object.assign(Error('RAW 解码器意外退出'), { code: reason, exitCode: code }))
        }
        try {
          resolve(reader.finish())
        } catch (error) {
          reject(error)
        }
      })
    })
  } finally {
    await input.close()
  }
}

function linearFrame({ width, height, stride, version, data }, { fbdd, recover }, decoder = 'libraw-native') {
  return {
    width, height, stride, format: 'rgb16', channels: 3, byteOrder: 'le',
    colorSpace: 'linear-srgb', transfer: 'linear', blackLevel: 0, whiteLevel: 65535,
    orientation: 1, data: data.buffer, variant: { decoder, version, fbdd, recover },
  }
}

module.exports = { expectedRawVariant, nativeBitmap, linearFrame, nativePath, threadCount, frameReader }
