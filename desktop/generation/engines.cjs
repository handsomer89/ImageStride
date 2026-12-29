'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { createModelStore } = require('../models/store.cjs')
const { localPath, fits, managedFiles, discardTarget } = require('./weights/files.cjs')
const { limitedTransfer } = require('./weights/transfer.cjs')
const { packs } = require('./engine-catalog.cjs')
const { getExtractor, unpack } = require('./extract.cjs')
const { unpackPortable } = require('./portable-install.cjs')
const { activate, directory, installation, inventory, discardInstallation } = require('./runtime.cjs')

const reserve = 512 * 1024 ** 2

// Only the main process supplies dependencies. Unit fixtures use tiny archives
// and a local extractor. Each authorized byte count covers a fixed set of files.
function createEngines({ base, previous = base, resources, notify, rows = packs, transport, extract, layout }) {
  const home = path.join(localPath(base), 'engines')
  const legacy = previous !== base && path.join(localPath(previous), 'engines')
  const downloads = path.join(home, 'downloads')
  const devices = new Map(rows.map((row) => [row.device ?? row.id, row.id]))
  const restart = new Map()
  const invalid = new Map()
  let slots = new Map()
  let revision = 0
  let active
  let closed = false
  const store = createModelStore({
    dir: downloads,
    manifest: rows.flatMap((row) => row.parts ?? [row]),
    transport: (...args) => active.transfer.request(...args),
    onEvent(event) {
      if (!active?.controller || active.controller.signal.aborted) return
      if (event.state === 'checking') report('checking')
      if (event.state === 'downloading' && !active.transfer.blocked)
        report('downloading', active.offset + event.received, event.source)
    },
  })
  async function inspect(row) {
    const archive = await managedFiles(downloads, row)
    const complete = archive.file?.bytes === row.bytes && invalid.get(row.id) !== archive.file.stamp
    const prefix = archive.partial?.bytes ?? 0
    const received = complete ? row.bytes
      : prefix <= row.bytes && restart.get(row.id) !== archive.partial?.stamp ? prefix : 0
    return { row, archive, received }
  }
  async function scan() {
    const request = ++revision
    const entries = await Promise.all(
      rows.map(async (pack) => {
        const destination = await inventory(home, pack)
        const old = legacy && await inventory(legacy, pack)
        // Keep the working engine selected across crashes, downloads and
        // failed probes. Only retiring its receipt commits a replacement.
        const current = old?.runtime ? old : destination
        const files = await Promise.all((pack.parts ?? [pack]).map(inspect))
        const received = files.reduce((n, item) => n + item.received, 0)
        const downloadBytes = files.reduce((n, { archive }) =>
          n + (archive.file?.bytes ?? 0) + (archive.partial?.bytes ?? 0), 0)
        const bundle = !pack.parts && resources ? path.join(resources, pack.file) : undefined
        const info = bundle && (await fs.lstat(bundle).catch(() => undefined))
        const bundled = info?.isFile() && info.size === pack.bytes ? bundle : undefined
        return [pack.id, { ...current, destination, old, pack, files, received, downloadBytes, bundled }]
      }),
    )
    if (!closed && revision === request) slots = new Map(entries)
  }
  function slot(device, preferred) {
    // Windows CPU reuses an installed vendor build. Apple has one unified
    // wheel set. Linux CPU is independent of the much larger CUDA runtime.
    if (device === 'cpu' && !devices.has('cpu')) {
      const selected = slots.get(preferred)
      if (selected?.runtime) return selected
      return [...slots.values()].find((item) => item.runtime) ?? slots.get(rows[0].id)
    }
    if (!devices.has(device)) throw Error('请选择有效的生成设备。')
    return slots.get(devices.get(device))
  }
  function resolve(device, preferred) {
    const { runtime } = slot(device, preferred)
    return runtime && { ...runtime, device }
  }
  function snapshot(device, preferred) {
    const options = [...new Set([...devices.keys(), 'cpu'])].map((key) => {
      const { pack, received, bundled, runtime, damaged, blocked, downloadBytes } = slot(key, preferred)
      return {
        device: key,
        edition: pack.id,
        name: pack.name,
        version: pack.version,
        file: pack.file,
        sha256: pack.sha256,
        bytes: pack.bytes,
        unpacked: pack.unpacked,
        received,
        bundled: !!bundled,
        installed: !!runtime,
        damaged: !!damaged,
        blocked: !!blocked,
        downloadBytes,
        ...(pack.parts && { components: pack.parts.length }),
      }
    })
    return { device, options, job: active && { ...active.job } }
  }
  function report(stage, received = 0, source) {
    active.job = { ...active.job, stage, received, source }
    notify()
  }
  async function task(device, current, stage, execute) {
    if (closed || active) throw Error('生成引擎正在处理其他任务。')
    const controller = new AbortController()
    active = {
      controller: stage === 'removing' ? undefined : controller,
      job: { device, edition: current.pack.id, stage, received: 0 },
    }
    notify()
    try {
      return await execute(controller.signal)
    } catch (error) {
      if (controller.signal.aborted) return
      if (error?.code === 'ENOSPC') throw Error('磁盘空间不足，请清理空间后重试。')
      if (error?.code) throw Error('无法准备生成引擎，请检查文件完整性和目录权限。')
      throw error
    } finally {
      try {
        if (!closed) await scan()
      } finally {
        active = undefined
        notify()
      }
    }
  }
  async function install(device, preferred, { approved, source, proxy, replacing }) {
    const current = slot(device, preferred)
    const { pack, bundled, received } = current
    if (replacing && current.old?.owner !== replacing) throw Error('引擎目录发生变化，请重新检查。')
    const target = replacing ? current.destination : current
    if (replacing && target.runtime) return { ...target.runtime, device }
    if (target.runtime || target.blocked || target.damaged)
      throw Error('此引擎目录已存在，请刷新后使用或先移除对应引擎。')
    const need = bundled ? 0 : pack.bytes - received
    if (!source && (approved?.edition !== pack.id || approved?.bytes !== need))
      throw Error('引擎下载量已变化，请重新确认。')
    return task(device, current, 'checking', async (signal) => {
      const exe = extract || pack.parts ? undefined : await getExtractor(resources)
      await directory(base)
      if (!(await fits(home, pack.unpacked + reserve + (source || bundled ? pack.bytes : need))))
        throw Error('引擎目录空间不足，请腾出下载、解压和临时文件所需空间。')
      await fs.mkdir(home, { recursive: true })
      await directory(home)
      signal.throwIfAborted()
      const input = source || bundled
      if (input) {
        const parent = pack.parts ? localPath(input) : await fs.realpath(path.dirname(localPath(input)))
        if (pack.parts) await directory(parent)
        if (!path.relative(parent, downloads)) throw Error('请从下载缓存之外选择离线包，或直接继续安装。')
      }
      const archives = []
      let completed = 0
      for (const { row, received: prefix } of current.files) {
        signal.throwIfAborted()
        const transfer = limitedTransfer(row, input ? 0 : row.bytes - prefix, transport)
        active.transfer = transfer
        active.part = row.id
        active.offset = completed
        if (input) {
          const file = pack.parts ? path.join(input, row.original) : localPath(input)
          try {
            await store.importFile(row.id, file)
          } catch {
            signal.throwIfAborted()
            throw Error('离线包大小或 SHA-256 未通过校验，请核对所选设备和版本。')
          }
        } else {
          const [result] = await store.install([row.id], { allowProxy: proxy === true })
          signal.throwIfAborted()
          if (result.state !== 'ready') {
            const files = await managedFiles(downloads, row)
            if (files.file) invalid.set(row.id, files.file.stamp)
            if (transfer.restart && files.partial) restart.set(row.id, files.partial.stamp)
            if (transfer.blocked) throw Error('无法按当前进度续传，请重新确认下载量。')
            throw Error((result.error ?? '引擎下载未完成。').replaceAll('模型', '引擎'))
          }
        }
        archives.push(await store.path(row.id))
        completed += row.bytes
      }
      signal.throwIfAborted()
      report('extracting')
      const runtime = await activate(home, pack, signal, async (folder) => {
        const progress = (n) => report('extracting', n)
        if (extract) await extract(pack.parts ? archives : archives[0], folder, signal, progress)
        else if (pack.parts) await unpackPortable(pack, archives, folder, resources, signal, progress)
        else await unpack(exe, archives[0], folder, signal, progress)
        signal.throwIfAborted()
        report('validating')
      })
      // The installation is now committed. Never remove the selected original.
      active.controller = undefined
      for (const { row } of current.files) await store.remove(row.id).catch(() => {})
      return { ...runtime, device }
    })
  }
  async function remove(device, preferred, archiveOnly, confirm, release) {
    const current = slot(device, preferred)
    const { pack, files, owner, destination } = current
    if (!archiveOnly && current.old?.runtime &&
        (destination.blocked || destination.damaged || destination.retired || destination.runtime))
      throw Error('请在存储管理中重新安装并验证新引擎，旧引擎仍可使用。')
    if (archiveOnly ? !files.some(({ archive }) => archive.file || archive.partial) : !owner) throw Error('没有可清理的专用文件。')
    return task(device, current, 'removing', async (signal) => {
      const base = current.old?.runtime ? legacy : home
      const target = archiveOnly ? downloads : installation(base, pack)
      if (!(await confirm(pack, target)) || closed) return
      signal.throwIfAborted()
      if (archiveOnly) {
        for (const { row, archive } of files)
          for (const kind of ['file', 'partial'])
            if (archive[kind]) await discardTarget(downloads, row, kind, archive[kind])
      } else {
        await release()
        if (!closed) {
          if (packs.includes(pack)) await require('../uninstall/engine.cjs').removeEngine(base, pack, undefined, owner)
          else await discardInstallation(base, pack, owner)
        }
      }
    })
  }
  function cancel() {
    if (!active?.controller) return
    active.controller.abort()
    if (active.part) store.cancel(active.part)
    notify()
  }
  return {
    scan,
    async previous() {
      if (!legacy) return []
      const found = []
      for (const pack of rows) {
        const slot = await inventory(legacy, pack)
        if (slot.runtime) found.push({ id: pack.id, name: pack.name, bytes: pack.unpacked, path: installation(legacy, pack) })
      }
      return found
    },
    async reinstall(device, edition, confirm, validate) {
      await scan()
      if (!legacy || !rows.some(row => row.id === edition)) throw Error('请选择有效的生成设备。')
      const { old, pack, destination, received, bundled } = slot(device, edition)
      if (!old?.runtime || pack.id !== edition || destination.blocked)
        throw Error('引擎目录发生变化，请重新检查。')
      const bytes = destination.runtime || bundled ? 0 : pack.bytes - received
      const repair = destination.damaged || !!destination.retired
      if (!(await confirm(pack, installation(home, pack), bytes, repair)) || closed) return
      const { removeEngine } = require('../uninstall/engine.cjs')
      if (repair) {
        // Only a matching receipt and the pinned package inventory authorize
        // cleanup. Retirement is resumable, and activate preserves leftovers.
        await task(device, slot(device, edition), 'removing', async () => {
          const fresh = await inventory(home, pack)
          const owner = destination.owner ?? destination.retired
          if (fresh.runtime || (fresh.owner ?? fresh.retired) !== owner ||
              (await inventory(legacy, pack)).runtime?.seal !== old.runtime.seal)
            throw Error('引擎目录发生变化，请重新检查。')
          await removeEngine(home, pack, layout, owner)
        })
        if (closed) return
      }
      const runtime = await install(device, edition, { approved: { edition, bytes }, replacing: old.owner })
      if (!runtime || closed) return
      const result = await task(device, slot(device, edition), 'probing', signal => validate(runtime, signal))
      if (!result || closed) return
      const refreshed = slot(device, edition)
      if (refreshed.destination.runtime?.seal !== runtime.seal) throw Error('引擎目录发生变化，请重新检查。')
      await task(device, refreshed, 'removing', () =>
        removeEngine(legacy, pack, layout, old.owner))
      return runtime
    },
    resolve,
    snapshot,
    install,
    remove,
    cancel,
    probe(device, edition, run) {
      return task(device, slot(device, edition), 'probing', run)
    },
    get busy() {
      return !!active
    },
    get canCancel() {
      return !!active?.controller && !active.controller.signal.aborted
    },
    close() {
      closed = true
      cancel()
      return store.close()
    },
  }
}

module.exports = { createEngines }
