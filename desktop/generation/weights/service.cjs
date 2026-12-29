'use strict'

const path = require('node:path')
const { createModelStore } = require('../../models/store.cjs')
const { denied } = require('../../models/locations.cjs')
const { required } = require('../catalog.cjs')
const {
  localPath,
  findLibrary,
  int4Path,
  findInt4Folder,
  entries,
  checkedTarget,
  discardTarget,
  hashFile,
  unchanged,
  fits,
} = require('./files.cjs')
const { approval, limitedTransfer } = require('./transfer.cjs')

// Internal dependency injection is for local fixtures. The public API in
// assets.cjs always uses the fixed and digest-pinned Qwen catalogue.
function weightService(options, rows) {
  const { directory, int4Folder: savedInt4, notify, transport, policy } = options
  let preferred = options.external ?? null
  const cache = localPath(directory)
  const index = new Map(rows.map((row) => [row.id, row]))
  const states = new Map(rows.map((row) => [row.id, { state: 'missing', received: 0 }]))
  const known = new Map(options.checked)
  const inventory = new Map()
  const failures = new Map()
  const restart = new Map()
  let int4Folder = null
  if (savedInt4) {
    try {
      int4Folder = int4Path(cache, savedInt4)
    } catch {} // Invalid saved optional paths must not block the INT8 library.
  }
  let external = null,
    discovered = false,
    closed = false,
    active
  let tail = Promise.resolve()

  function snapshot() {
    return {
      external,
      int4Folder,
      busy: !!active,
      canCancel: !!active?.controller && !active.controller.signal.aborted,
      files: rows.map(({ id, file, name, bytes, sha256 }) => ({
        id,
        file,
        name,
        bytes,
        sha256,
        localBytes: inventory.get(id)?.file?.bytes,
        partialBytes: inventory.get(id)?.partial?.bytes,
        ...states.get(id),
      })),
    }
  }
  function emit() {
    if (!closed && notify)
      try {
        notify(snapshot())
      } catch {} // Detached windows cannot invalidate a task.
  }
  function set(id, state, received = 0, info = {}) {
    states.set(id, { state, received, ...info })
    emit()
  }
  function serialize(job) {
    const result = tail.then(job)
    tail = result.catch(() => {})
    return result
  }
  function checkOpen() {
    if (closed) throw Error('扩散模型管理已关闭')
  }

  const store = createModelStore({
    dir: cache,
    policy,
    manifest: rows,
    transport: (url, options) => active.transfer.request(url, options),
    onEvent({ id, state, received, source }) {
      if (!active?.controller || active.controller.signal.aborted) return
      if (state === 'downloading' && (!active.limit || active.transfer.blocked)) return
      const info = { origin: 'local' }
      if (source) info.source = source
      if (state === 'checking' || state === 'downloading') set(id, state, received, info)
    },
  })
  function cached(entry) {
    const record = known.get(entry.path)
    if (record?.stamp === entry.stamp) return record.valid
    known.delete(entry.path)
  }
  function location(entry) {
    return entry.source ? { origin: entry.origin, source: entry.source } : { origin: entry.origin }
  }
  function ready(row, entry) {
    restart.delete(row.id)
    known.set(entry.path, { stamp: entry.stamp, valid: true })
    set(row.id, 'ready', row.bytes, location(entry))
    return entry
  }
  async function scanRow(row) {
    const data = await entries(cache, external, row, int4Folder, policy)
    inventory.set(row.id, data.managed)
    // Forget detached paths only. A change to one library should not trigger
    // a fresh multi-GiB read of files still supplied by the other library.
    for (const file of known.keys())
      if (path.basename(file) === row.file && !data.choices.some((item) => item.path === file))
        known.delete(file)
    if (restart.get(row.id) === data.received) data.received = 0
    else restart.delete(row.id)
    const valid = data.choices.find((item) => cached(item) === true)
    const available = data.choices.find((item) => cached(item) === undefined)
    const error =
      failures.get(row.id) ?? (data.choices.length ? '模型 SHA-256 校验失败，请核对来源' : data.error)
    const info = valid
      ? { state: 'ready', received: row.bytes, ...location(valid) }
      : available
        ? { state: 'available', received: 0, ...location(available) }
        : error
          ? { state: 'error', received: data.received, error }
          : { state: 'missing', received: data.received }
    states.set(row.id, info)
    return data
  }
  function selectLibrary(next) {
    if (external === next) return
    external = next
    failures.clear()
  }
  async function discover() {
    if (!discovered) {
      selectLibrary(await findLibrary(cache, rows, preferred))
      // A user-selected disk can be reconnected while the editor stays open.
      discovered = external !== null || preferred === null
    }
  }
  async function refresh() {
    await discover()
    for (const row of rows) await scanRow(row)
    return snapshot()
  }

  async function verifyOne(row, signal) {
    const data = await scanRow(row)
    signal.throwIfAborted()
    const valid = data.choices.find((entry) => cached(entry) === true)
    if (valid) return ready(row, valid)
    for (const item of data.choices) {
      if (cached(item) === false) continue
      const report = (n) => set(row.id, 'checking', n, location(item))
      report(0)
      try {
        const digest = await hashFile(item, signal, report)
        if (digest === row.sha256) return ready(row, item)
        known.set(item.path, { stamp: item.stamp, valid: false })
      } catch {
        signal.throwIfAborted()
        data.error = '校验时无法读取模型或文件已变更，请重试'
      }
    }
    const error = data.error ?? (data.choices.length ? '模型 SHA-256 校验失败，请核对来源' : undefined)
    if (error) set(row.id, 'error', data.received, { error })
    else set(row.id, 'missing', data.received)
  }

  async function installOne(row, allowProxy, signal, limit) {
    const transfer = limitedTransfer(row, limit, transport)
    active.transfer = transfer
    active.limit = limit
    const [event] = await store.install([row.id], { allowProxy })
    signal.throwIfAborted()
    if (event.state !== 'ready') {
      inventory.set(row.id, (await entries(cache, external, row, int4Folder, policy)).managed)
      let error = event.error || '下载未完成，可继续下载'
      let received = event.received
      if ((transfer.restart || restart.get(row.id) === received) && received > 0 && received < row.bytes) {
        restart.set(row.id, received)
        received = 0
        error = '下载源无法续传，需重新下载整份文件。请确认下方大小后重试。'
      } else if (transfer.blocked) {
        error = '暂存文件校验失败或断点已变更。请确认下方大小后重试。'
      }
      failures.set(row.id, error)
      set(row.id, 'error', received, { error })
      return false
    }
    const data = await entries(cache, external, row, int4Folder, policy)
    inventory.set(row.id, data.managed)
    const local = data.choices.find((item) => item.origin === 'local')
    // Re-check once against the store's verified identity before the
    // metadata stamp is added to the shared in-memory readiness cache.
    if (!local || (await store.path(row.id)) !== local.path || !(await unchanged(local)))
      throw Error('安装后模型已变更，请重新校验')
    ready(row, local)
    return true
  }

  async function run(mode, variant = 'turbo', options = {}) {
    checkOpen()
    const ids = required(variant)
    if (active) throw Error('模型任务进行中，请稍候')
    const limits = mode === 'install' ? approval(ids, index, states, options?.approved) : null
    const controller = new AbortController()
    const { signal } = controller
    active = { controller, ids }
    const task = serialize(async () => {
      try {
        signal.throwIfAborted()
        await discover()
        for (const row of rows) if (!ids.includes(row.id)) await scanRow(row)
        const prepared = new Map(),
          missing = []
        let stagingFailed = false
        for (const id of ids) {
          signal.throwIfAborted()
          failures.delete(id)
          const row = index.get(id)
          const item = await verifyOne(row, signal)
          if (item) prepared.set(id, item)
          else if (mode !== 'resolve' && states.get(id).received === row.bytes) {
            // Cancellation during the final hash can leave a complete .part.
            // Activate all such files offline before any network request.
            if (!(await installOne(row, false, signal, 0))) stagingFailed = true
          } else missing.push(row)
        }
        signal.throwIfAborted()
        if (mode === 'install' && missing.length && !stagingFailed) {
          const plan = missing.map((row) => ({ row, left: row.bytes - states.get(row.id).received }))
          if (plan.some(({ row, left }) => left > (limits.get(row.id) ?? 0)))
            throw Error('本地文件或续传进度已变化，下载量已更新。请确认后重新点击下载。')
          const bytes = plan.reduce((sum, item) => sum + item.left, 0)
          if (!(await fits(cache, bytes))) throw Error('模型目录空间不足，请释放磁盘空间或选择已有模型')
          for (const { row, left } of plan) {
            signal.throwIfAborted()
            if (!(await installOne(row, options?.allowProxy === true, signal, left))) break
          }
        }
        if (mode === 'resolve') {
          if (missing.length) throw Error('请先准备并校验所选千问模型的三个组件')
          for (const [id, item] of prepared) {
            signal.throwIfAborted()
            if (!(await unchanged(item))) {
              await scanRow(index.get(id))
              throw Error('模型文件已发生变化，请重新校验')
            }
          }
          signal.throwIfAborted()
          return {
            diffusion: prepared.get(variant).path,
            textEncoder: prepared.get(ids[1]).path,
            vae: prepared.get('vae').path,
          }
        }
      } catch (error) {
        if (!signal.aborted) throw error
        if (mode === 'resolve') throw Error('模型校验已取消')
      } finally {
        if (signal.aborted && !closed) await refresh().catch(() => {})
        active = undefined
        emit()
      }
      return snapshot()
    })
    emit()
    return task
  }

  async function remove(id, kind, confirm, release) {
    checkOpen()
    const row = index.get(id)
    if (!row || (kind !== 'file' && kind !== 'partial')) throw Error('请选择一个有效的本机组件')
    if (active) throw Error('模型任务进行中，完成后可清理本机文件')
    const seen = inventory.get(id)?.[kind]
    if (!seen) throw Error('没有可清理的本机文件，外部模型库始终只读')
    if (typeof confirm !== 'function' || typeof release !== 'function') throw Error('请先确认清理操作')
    // Reserve the service through confirmation and any worker shutdown.
    // This is deliberately separate from a cancellable network task.
    active = { removing: true }
    const task = serialize(async () => {
      try {
        await checkedTarget(cache, row, kind, seen)
        checkOpen()
        const selected = await confirm({
          id,
          name: row.name,
          file: path.basename(seen.path),
          bytes: seen.bytes,
        })
        if (selected === true) {
          checkOpen()
          await checkedTarget(cache, row, kind, seen)
          // An in-place edit can retain the same file ID. A receipt alone
          // cannot authorize deleting a different file's contents.
          if (policy) {
            if (!policy.owns(seen)) throw Error(denied)
            if (kind === 'file') {
              if (seen.bytes !== row.bytes) throw Error(denied)
              const valid = cached(seen) ?? (await hashFile(seen, new AbortController().signal, () => {})) === row.sha256
              if (!valid) throw Error(denied)
            }
          }
          checkOpen()
          await release()
          checkOpen()
          await discardTarget(cache, row, kind, seen)
          policy?.forget(seen.path)
          failures.delete(id)
          if (kind === 'partial') restart.delete(id)
          await scanRow(row)
        }
      } catch (error) {
        if (!closed) await scanRow(row)
        throw error
      } finally {
        active = undefined
        emit()
      }
      return snapshot()
    })
    emit()
    return task
  }

  function cancel() {
    if (active?.controller && !active.controller.signal.aborted) {
      active.controller.abort()
      for (const id of active.ids) store.cancel(id)
      emit()
    }
    return snapshot()
  }
  return {
    snapshot,
    async scan() {
      checkOpen()
      if (active) return snapshot()
      return serialize(refresh)
    },
    async setExternal(dir, persist) {
      checkOpen()
      if (active) throw Error('模型任务进行中，完成后可切换目录')
      if (dir === undefined) throw Error('请选择模型目录')
      return serialize(async () => {
        const next = await findLibrary(cache, rows, dir)
        if (dir !== null && !next) throw Error('未找到匹配文件，请选择含千问权重的 models 文件夹')
        if (persist) await persist(next)
        preferred = next
        selectLibrary(next)
        discovered = true
        const result = await refresh()
        emit()
        return result
      })
    },
    async setInt4Folder(dir, persist) {
      checkOpen()
      if (active) throw Error('模型任务进行中，完成后可切换 INT4 文件夹')
      if (dir === undefined) throw Error('请选择 INT4 文件夹')
      return serialize(async () => {
        const next = await findInt4Folder(cache, rows, dir)
        if (persist) await persist(next)
        if (int4Folder !== next) {
          int4Folder = next
          failures.delete('turbo4')
          failures.delete('text4')
        }
        const result = await refresh()
        emit()
        return result
      })
    },
    verify: (variant) => run('verify', variant),
    install: (variant, options) => run('install', variant, options),
    resolve: (variant) => run('resolve', variant),
    remove,
    cancel,
    async close() {
      closed = true
      cancel()
      await Promise.all([tail, store.close()])
      known.clear()
    },
  }
}

module.exports = { weightService }
