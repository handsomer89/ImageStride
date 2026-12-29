const fs = require('node:fs/promises')
const { constants } = require('node:fs')
const { join, resolve, relative, isAbsolute } = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { token, directoryId } = require('../generation/weights/files.cjs')
const { conflict, denied } = require('./locations.cjs')
const { openModel, dispose, endpoint, abortable } = require('./transport.cjs')

class StorageError extends Error {}
class IntegrityError extends Error {}
// An invalid response has not contributed any bytes. It says nothing about
// the prefix on disk, which another approved source may be able to resume.
class ResponseError extends IntegrityError {}
const identity = (info) => [info.dev, info.ino, info.birthtimeNs].join('/')
const stamp = (info) => [identity(info), info.size, info.mtimeNs, info.ctimeNs].join('/')
const bigint = { bigint: true }
const lengthOf = (info) => Number(info?.size ?? 0n)
const diskFailure = (error) =>
  error instanceof StorageError ||
  [
    'ENOSPC',
    'EDQUOT',
    'EACCES',
    'EPERM',
    'EBUSY',
    'EROFS',
    'EISDIR',
    'ENOTDIR',
    'ELOOP',
    'EEXIST',
    'ENOENT',
    'EFBIG',
    'EIO',
    'EMFILE',
    'ENFILE',
  ].includes(error?.code)
function message(error) {
  if (error instanceof StorageError || error instanceof IntegrityError) return error.message
  if (['ENOSPC', 'EDQUOT'].includes(error?.code)) return '磁盘空间不足，请清理后继续'
  if (diskFailure(error)) return '无法写入模型目录，请检查权限和磁盘空间'
  return '下载中断，请检查网络或导入模型文件'
}

// Scope all mutable files to a single, non-redirected directory. The store
// never writes through a symlink, a junction or a file with additional links.
function storage(dir, policy) {
  const root = resolve(dir)
  let folder
  async function check() {
    if (!folder && !policy?.custom) await fs.mkdir(root, { recursive: true })
    const current = await fs.lstat(root, bigint)
    if (
      !current.isDirectory() ||
      relative(root, await fs.realpath(root)) ||
      (folder && folder !== directoryId(current))
    )
      throw new StorageError('模型目录已变更，请检查存储位置')
    folder = directoryId(current)
  }
  async function stat(file) {
    await check()
    let info
    try {
      info = await fs.lstat(file, bigint)
    } catch (error) {
      if (error.code === 'ENOENT') return
      throw error
    }
    if (!info.isFile() || info.nlink !== 1n) throw new StorageError('模型文件不能是链接或目录')
    return info
  }
  async function discard(file, expected) {
    const info = await stat(file)
    if (!info) return
    if (expected && stamp(info) !== expected) throw new StorageError(conflict)
    policy?.assertOwned(file, info)
    await fs.unlink(file)
    policy?.forget(file)
  }
  async function writable(file, offset, expected, signal) {
    const prior = await stat(file)
    policy?.assertOwned(file, prior)
    if ((prior && stamp(prior)) !== (expected && stamp(expected)))
      throw new StorageError('下载暂存文件已变更')
    signal.throwIfAborted()
    const out = await fs.open(file, prior ? 'r+' : 'wx', 0o600)
    try {
      const current = await out.stat(bigint)
      if (
        !current.isFile() ||
        current.nlink !== 1n ||
        (prior && stamp(prior) !== stamp(current)) ||
        (offset && lengthOf(current) !== offset)
      )
        throw new StorageError('下载暂存文件已变更')
      signal.throwIfAborted()
      if (!prior) policy?.record(file, current)
      if (offset === 0 && prior) await out.truncate(0)
      return out
    } catch (error) {
      await out.close()
      throw error
    }
  }
  return { stat, discard, writable }
}

async function hash(file, info, signal) {
  const handle = await fs.open(file, 'r')
  try {
    if (stamp(await handle.stat(bigint)) !== stamp(info)) throw new StorageError('模型文件已变更')
    const sha = createHash('sha256')
    const block = Buffer.allocUnsafe(Math.min(512 * 1024, lengthOf(info)))
    let position = 0
    while (position < lengthOf(info)) {
      signal?.throwIfAborted()
      const { bytesRead } = await handle.read(
        block,
        0,
        Math.min(block.length, lengthOf(info) - position),
        position,
      )
      if (!bytesRead) throw new IntegrityError('模型文件不完整')
      sha.update(block.subarray(0, bytesRead))
      position += bytesRead
    }
    return sha.digest('hex')
  } finally {
    await handle.close()
  }
}

// A server may ignore Range and send the entire model. Only a valid 206
// response with the precise offset and total is ever appended.
function validateResponse(response, total, offset) {
  const { status, header } = response
  if (status === 416 && offset) throw new ResponseError('下载源不支持当前断点')
  if (status !== 200 && status !== 206) throw Error('下载源不可用')
  const range = header('content-range')
  if (status === 206) {
    if (!offset || range.toLowerCase() !== `bytes ${offset}-${total - 1}/${total}`)
      throw new ResponseError('下载源返回的文件范围不匹配')
  } else {
    if (range) throw new ResponseError('下载源返回的文件范围不匹配')
    offset = 0
  }
  const size = header('content-length')
  const encoding = header('content-encoding')
  if (
    (size && (size !== String(total - offset) || header('transfer-encoding'))) ||
    (encoding && !/^identity$/i.test(encoding)) ||
    /^(text\/html|application\/(json|xhtml\+xml)|multipart\/)/i.test(header('content-type'))
  )
    throw new ResponseError('下载源返回的模型内容不匹配')
  return offset
}

function createModelStore({ dir, manifest, onEvent = () => {}, transport, policy, checked }) {
  if (!isAbsolute(dir)) throw Error('需要绝对模型目录')
  const cache = storage(dir, policy)
  const rows = new Map()
  const names = new Set()
  const jobs = new Map()
  const states = new Map()
  const verified = new Map()
  let tail = Promise.resolve()
  let listing
  let closed = false
  for (const item of manifest) {
    const { id, file, bytes, sha256, sources } = item
    if (
      typeof id !== 'string' ||
      !id ||
      rows.has(id) ||
      typeof file !== 'string' ||
      !/^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/i.test(file) ||
      names.has(file.toLowerCase()) ||
      /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(file) ||
      !Number.isSafeInteger(bytes) ||
      bytes < 1 ||
      !/^[a-f0-9]{64}$/.test(sha256) ||
      !Array.isArray(sources)
    )
      throw Error('模型清单无效')
    names.add(file.toLowerCase())
    const targets = sources.map(({ label, url, redirectHosts }) => ({
      label,
      url: endpoint(url).href,
      redirectHosts: Array.isArray(redirectHosts) ? [...redirectHosts] : undefined,
    }))
    rows.set(id, {
      id,
      bytes,
      sha256,
      sources: targets,
      file: join(dir, file),
      part: join(dir, '.' + file + '.part'),
    })
    states.set(id, { id, state: 'missing', received: 0, total: bytes })
  }
  function model(id) {
    if (!rows.has(id)) throw Error('未知模型')
    return rows.get(id)
  }
  const readOnly = new Set()
  function publish(m, state, received = 0, extra = {}) {
    if (readOnly.has(m.id)) extra = { ...extra, readOnly: true }
    const event = Object.freeze({ id: m.id, state, received, total: m.bytes, ...extra })
    states.set(m.id, event)
    if (!closed)
      try {
        onEvent(event)
      } catch {} // A closing window cannot invalidate an install.
    return event
  }
  async function valid(m, file, signal) {
    const info = await cache.stat(file)
    if (file === m.file && policy) {
      if (info && !policy.owns({ path: file, stamp: token(info) })) readOnly.add(m.id)
      else readOnly.delete(m.id)
    }
    if (lengthOf(info) !== m.bytes) return false
    if (file === m.file && checked?.get(file)?.stamp === token(info)) {
      if (!checked.get(file).valid) return false
      verified.set(m.id, stamp(info))
    }
    if (file === m.file && verified.get(m.id) === stamp(info)) return true
    const digest = await hash(file, info, signal)
    const after = await cache.stat(file)
    if (!after || stamp(after) !== stamp(info)) throw new StorageError('校验过程中模型发生变更')
    if (digest !== m.sha256) return false
    if (file === m.file) verified.set(m.id, stamp(after))
    return true
  }
  async function partial(m) {
    const info = await cache.stat(m.part)
    if (info && policy && !policy.owns({ path: m.part, stamp: token(info) })) return 0
    const size = lengthOf(info)
    return size <= m.bytes ? size : 0
  }
  async function inspect(m) {
    if (jobs.has(m.id)) return states.get(m.id)
    const checking = publish(m, 'checking')
    try {
      const ready = await valid(m, m.file)
      const broken = !ready && !!(await cache.stat(m.file))
      const size = ready ? m.bytes : await partial(m)
      if (states.get(m.id) !== checking) return states.get(m.id)
      if (broken) return publish(m, 'error', size, { error: '文件校验不通过，请重新下载或导入' })
      return publish(m, ready ? 'ready' : 'missing', size)
    } catch (error) {
      if (states.get(m.id) !== checking) return states.get(m.id)
      return publish(m, 'error', 0, { error: message(error) })
    }
  }
  async function activate(m, file, signal) {
    publish(m, 'checking', m.bytes)
    if (!(await valid(m, file, signal))) throw new IntegrityError('模型 SHA-256 校验失败，请检查来源')
    const current = await cache.stat(m.file)
    signal.throwIfAborted()
    let installed
    if (policy) {
      // A picker can point to a folder with private files. Never let rename
      // silently replace a file which appeared while the download was running.
      if (current) throw new StorageError(conflict)
      const staged = await cache.stat(file)
      policy.reserve(m.file, file, staged)
      let linked = true
      try {
        await fs.link(file, m.file)
      } catch (error) {
        if (!['ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV', 'EMLINK'].includes(error.code)) throw error
        linked = false
        await fs.copyFile(file, m.file, constants.COPYFILE_EXCL)
      }
      const dest = await fs.lstat(m.file, bigint)
      const prior = await fs.lstat(file, bigint)
      if (!dest.isFile() || identity(prior) !== identity(staged) ||
          (linked && (prior.nlink !== 2n || identity(dest) !== identity(staged)))) throw new StorageError(conflict)
      await fs.unlink(file)
      installed = await cache.stat(m.file)
      if (!installed || identity(installed) !== identity(dest)) throw new StorageError(conflict)
    } else await fs.rename(file, m.file)
    verified.delete(m.id)
    if (!(await valid(m, m.file))) throw new IntegrityError('模型安装后校验失败')
    if (policy) {
      if (verified.get(m.id) !== stamp(installed)) throw new StorageError(conflict)
      policy.complete(m.file, installed)
      readOnly.delete(m.id)
    }
    return publish(m, 'ready', m.bytes)
  }

  async function download(m, source, proxy, signal, offset, canSwitch, staged) {
    const timeout = new AbortController()
    const stop = AbortSignal.any([signal, timeout.signal])
    const label = source.label + (proxy ? ' · 系统代理' : '')
    let response,
      file,
      received = offset
    let timer, rateTimer
    const stall = () => {
      clearTimeout(timer)
      timer = setTimeout(() => timeout.abort(), 18000)
    }
    const cancel = () => dispose(response?.body)
    stop.addEventListener('abort', cancel, { once: true })
    try {
      publish(m, 'downloading', offset, { source: label })
      stall()
      response = await openModel(source, { offset, signal: stop, proxy, transport })
      stop.throwIfAborted()
      received = validateResponse(response, m.bytes, offset)
      const start = received
      let last = received,
        lastEvent = Date.now()
      // Fall back if a connection is alive but too slow to deliver a model.
      if (canSwitch)
        rateTimer = setInterval(() => {
          if (received - last < 32 * 1024 * 20 && m.bytes - received > 256 * 1024) timeout.abort()
          last = received
        }, 20000)
      const iterator = response.body[Symbol.asyncIterator]()
      for (;;) {
        const { done, value: chunk } = await abortable(iterator.next(), stop)
        if (done) break
        stop.throwIfAborted()
        if (!(chunk instanceof Uint8Array) || received + chunk.byteLength > m.bytes) {
          if (!file) throw new ResponseError('下载内容超出模型大小')
          if (start) {
            await file.truncate(start)
            throw new ResponseError('下载内容超出模型大小')
          }
          throw new IntegrityError('下载内容超出模型大小')
        }
        if (!chunk.byteLength) continue
        // A 200 response to a Range request restarts from zero. Do not
        // truncate a usable checkpoint for a refused, empty or stalled body.
        file ??= await cache.writable(m.part, received, staged, stop)
        stall()
        let cursor = 0
        while (cursor < chunk.length) {
          stop.throwIfAborted()
          const { bytesWritten } = await file.write(chunk, cursor, chunk.length - cursor, received)
          if (!bytesWritten) throw new StorageError('暂存文件写入失败')
          cursor += bytesWritten
          received += bytesWritten
        }
        if (Date.now() - lastEvent >= 200) {
          publish(m, 'downloading', received, { source: label })
          lastEvent = Date.now()
        }
      }
      stop.throwIfAborted()
      if (!file || received !== m.bytes) throw Error('下载意外中断')
      await file.sync()
    } finally {
      clearTimeout(timer)
      clearInterval(rateTimer)
      stop.removeEventListener('abort', cancel)
      dispose(response?.body)
      try {
        if (file && policy?.custom) policy.record(m.part, await file.stat(bigint))
      } finally {
        await file?.close()
      }
    }
  }

  async function fetchOne(m, signal, allowProxy) {
    const prior = states.get(m.id)
    if (prior.state !== 'ready') publish(m, 'checking', prior.received)
    if (await valid(m, m.file, signal))
      return prior.state === 'ready' ? prior : publish(m, 'ready', m.bytes)
    if (policy && await cache.stat(m.file)) throw new StorageError(conflict)
    policy?.assertOwned(m.part, await cache.stat(m.part))
    if (prior.state === 'ready') publish(m, 'checking')
    let failure
    if (lengthOf(await cache.stat(m.part)) >= m.bytes) {
      try {
        return await activate(m, m.part, signal)
      } catch (error) {
        if (!(error instanceof IntegrityError)) throw error
        await cache.discard(m.part)
      }
    }
    for (const proxy of allowProxy ? [false, true] : [false]) {
      for (const source of m.sources) {
        const canSwitch = source !== m.sources.at(-1) || (!proxy && allowProxy)
        let restart = false
        // At most one retry per source and route. Prefer another mirror on
        // interruption, then give the final source one chance to resume.
        for (let trial = 0; trial < 2; trial++) {
          signal.throwIfAborted()
          const staged = await cache.stat(m.part)
          const offset = restart ? 0 : lengthOf(staged)
          try {
            // A reset after the final payload byte can leave a complete
            // checkpoint. Never ask a mirror for a range starting at EOF.
            if (offset < m.bytes)
              await download(m, source, proxy, signal, offset, canSwitch, staged)
            return await activate(m, m.part, signal)
          } catch (error) {
            signal.throwIfAborted()
            if (diskFailure(error)) throw error
            failure = error
            if (error instanceof IntegrityError) {
              if (!(error instanceof ResponseError)) await cache.discard(m.part)
              if (offset && trial === 0) {
                restart = true
                continue
              }
            } else if (trial === 0 && !canSwitch && (await partial(m)) > offset) {
              continue
            }
            break
          }
        }
      }
    }
    throw failure ?? Error('没有可用下载源')
  }

  function schedule(m, kind, work) {
    if (closed) throw Error('模型管理已关闭')
    const prior = jobs.get(m.id)
    if (prior) {
      if (prior.kind === kind && kind === 'install') return prior.promise
      throw Error('请等待当前模型任务完成')
    }
    const controller = new AbortController()
    const job = { kind, controller, prior: states.get(m.id), started: false }
    const queuedCancel = new Promise((resolve) => {
      job.finish = resolve
    })
    const workPromise = tail.then(async () => {
      if (jobs.get(m.id) !== job) return
      job.started = true
      const { signal } = controller
      try {
        signal.throwIfAborted()
        return await work(signal)
      } catch (error) {
        if (await valid(m, m.file).catch(() => false)) {
          const ready = publish(m, 'ready', m.bytes)
          if (kind === 'import' || kind === 'remove') throw error
          return ready
        }
        const size = await partial(m).catch(() => 0)
        if (signal.aborted) return publish(m, 'missing', size)
        const failed = publish(m, 'error', size, { error: message(error) })
        if (kind !== 'install') throw error
        return failed
      } finally {
        jobs.delete(m.id)
      }
    })
    job.promise = Promise.race([workPromise, queuedCancel])
    // An early cancellation resolves that caller immediately, without letting
    // later tasks overtake a transfer which is already active.
    tail = workPromise.catch(() => {})
    jobs.set(m.id, job)
    // A previously verified dependency remains usable while a different
    // file is in the queue. The worker still revalidates it before reuse.
    if (kind !== 'install' || job.prior.state !== 'ready') publish(m, 'queued', job.prior.received)
    return job.promise
  }
  function cancel(id) {
    const m = model(id)
    const job = jobs.get(id)
    if (!job || job.kind === 'remove') return
    job.controller.abort()
    if (!job.started) {
      jobs.delete(id)
      job.finish(publish(m, job.prior.state === 'ready' ? 'ready' : 'missing', job.prior.received))
    }
  }
  return {
    get busy() { return jobs.size > 0 },
    async list() {
      listing ??= Promise.all([...rows.values()].map(inspect))
        .then(() => [...states.values()])
        .finally(() => {
          listing = undefined
        })
      return listing
    },
    async path(id) {
      const m = model(id)
      try {
        if (!closed && (await valid(m, m.file))) return m.file
        if (!closed && !jobs.has(id)) await inspect(m)
      } catch (error) {
        if (!closed && !jobs.has(id)) publish(m, 'error', 0, { error: message(error) })
      }
      throw Error('请先安装并校验本地模型')
    },
    async install(ids, options = {}) {
      if (!Array.isArray(ids)) throw Error('模型清单无效')
      const requested = [...new Set(ids.map(model))]
      if (requested.some((m) => jobs.has(m.id) && jobs.get(m.id).kind !== 'install'))
        throw Error('请等待当前模型任务完成')
      return Promise.all(
        requested.map((m) =>
          schedule(m, 'install', (signal) => fetchOne(m, signal, options.allowProxy === true)),
        ),
      )
    },
    cancel,
    async remove(id) {
      const m = model(id)
      cancel(id)
      await jobs.get(id)?.promise.catch(() => {})
      return schedule(m, 'remove', async () => {
        const file = await cache.stat(m.file)
        policy?.assertOwned(m.file, file)
        if (policy && file && !(await valid(m, m.file))) throw new StorageError(denied)
        await cache.discard(m.part)
        if (file) await cache.discard(m.file, stamp(file))
        verified.delete(id)
        return publish(m, 'missing')
      })
    },
    async importFile(id, source) {
      const m = model(id)
      if (!isAbsolute(source)) throw Error('请从本地文件选择器导入')
      return schedule(m, 'import', async (signal) => {
        publish(m, 'checking')
        if (policy && await valid(m, m.file, signal)) return publish(m, 'ready', m.bytes)
        if (policy && await cache.stat(m.file)) throw new StorageError(conflict)
        policy?.assertOwned(m.part, await cache.stat(m.part))
        const info = await fs.lstat(source)
        if (!info.isFile() || info.size !== m.bytes) throw new IntegrityError('模型文件大小不匹配')
        const temp = m.part + '.' + randomUUID()
        await cache.stat(temp)
        await fs.copyFile(source, temp, constants.COPYFILE_EXCL)
        const staged = await cache.stat(temp)
        try {
          const ready = await activate(m, temp, signal)
          await cache.discard(m.part)
          return ready
        } finally {
          const remaining = await cache.stat(temp)
          if (remaining && stamp(remaining) === stamp(staged)) await fs.unlink(temp)
        }
      })
    },
    close() {
      closed = true
      for (const id of jobs.keys()) cancel(id)
      return tail
    },
  }
}
module.exports = { createModelStore }
