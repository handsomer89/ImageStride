'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { createModelStore } = require('../models/store.cjs')
const { localPath, fits, managedFiles, discardTarget } = require('./weights/files.cjs')
const { limitedTransfer } = require('./weights/transfer.cjs')
const { packs } = require('./engine-catalog.cjs')
const { getExtractor, unpack } = require('./extract.cjs')
const { activate, directory, installation, inventory, discardInstallation } = require('./runtime.cjs')

const reserve = 512 * 1024 ** 2

// Only the main process supplies dependencies. Unit fixtures use tiny archives
// and a local extractor. Production has exactly three immutable packages.
function createEngines({ base, resources, notify, rows = packs, transport, extract }) {
  const home = path.join(localPath(base), 'engines')
  const downloads = path.join(home, 'downloads')
  const index = new Map(rows.map((row) => [row.id, row]))
  const restart = new Map()
  const invalid = new Map()
  let slots = new Map()
  let revision = 0
  let active
  let closed = false
  const store = createModelStore({
    dir: downloads,
    manifest: rows,
    transport: (...args) => active.transfer.request(...args),
    onEvent(event) {
      if (!active?.controller || active.controller.signal.aborted) return
      if (event.state === 'checking') report('checking')
      if (event.state === 'downloading' && !active.transfer.blocked)
        report('downloading', event.received, event.source)
    },
  })
  async function scan() {
    const request = ++revision
    const entries = await Promise.all(
      rows.map(async (pack) => {
        const current = await inventory(home, pack)
        const archive = await managedFiles(downloads, pack)
        const bundle = resources && path.join(resources, pack.file)
        const info = bundle && (await fs.lstat(bundle).catch(() => undefined))
        const bundled = info?.isFile() && info.size === pack.bytes ? bundle : undefined
        const complete = archive.file?.bytes === pack.bytes && invalid.get(pack.id) !== archive.file.stamp
        const prefix = archive.partial?.bytes ?? 0
        const received = complete
          ? pack.bytes
          : prefix <= pack.bytes && restart.get(pack.id) !== archive.partial?.stamp
            ? prefix
            : 0
        return [pack.id, { ...current, pack, archive, received, bundled }]
      }),
    )
    if (!closed && revision === request) slots = new Map(entries)
  }
  function slot(device, preferred) {
    if (device === 'cpu') {
      const selected = slots.get(preferred)
      if (selected?.runtime) return selected
      return [...slots.values()].find((item) => item.runtime) ?? slots.get('nvidia')
    }
    if (!index.has(device)) throw Error('请选择有效的生成设备。')
    return slots.get(device)
  }
  function resolve(device, preferred) {
    const { runtime } = slot(device, preferred)
    return runtime && { ...runtime, device }
  }
  function snapshot(device, preferred) {
    const options = [...index.keys(), 'cpu'].map((key) => {
      const { pack, received, bundled, runtime, damaged, blocked, archive } = slot(key, preferred)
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
        downloadBytes: (archive.file?.bytes ?? 0) + (archive.partial?.bytes ?? 0),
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
  async function install(device, preferred, { approved, source, proxy }) {
    const current = slot(device, preferred)
    const { pack, bundled, received } = current
    if (current.runtime || current.blocked || current.damaged)
      throw Error('此引擎目录已存在，请刷新后使用或先移除对应引擎。')
    const need = bundled ? 0 : pack.bytes - received
    if (!source && (approved?.edition !== pack.id || approved?.bytes !== need))
      throw Error('引擎下载量已变化，请重新确认。')
    return task(device, current, 'checking', async (signal) => {
      const exe = extract ? undefined : await getExtractor(resources)
      await directory(base)
      if (!(await fits(home, pack.unpacked + reserve + (source || bundled ? pack.bytes : need))))
        throw Error('引擎目录空间不足，请腾出下载、解压和临时文件所需空间。')
      await fs.mkdir(home, { recursive: true })
      await directory(home)
      signal.throwIfAborted()
      const transfer = limitedTransfer(pack, source ? 0 : need, transport)
      active.transfer = transfer
      if (source || bundled) {
        // A user-selected file is read once and remains untouched. The store
        // copies it to its own staging area and verifies the fixed digest.
        const input = localPath(source || bundled)
        const parent = await fs.realpath(path.dirname(input))
        if (!path.relative(parent, downloads)) throw Error('请从下载缓存之外选择离线包，或直接继续安装。')
        try {
          await store.importFile(pack.id, input)
        } catch {
          signal.throwIfAborted()
          throw Error('离线包大小或 SHA-256 未通过校验，请核对所选设备和版本。')
        }
      } else {
        const [result] = await store.install([pack.id], { allowProxy: proxy === true })
        signal.throwIfAborted()
        if (result.state !== 'ready') {
          const files = await managedFiles(downloads, pack)
          if (files.file) invalid.set(pack.id, files.file.stamp)
          if (transfer.restart && files.partial) restart.set(pack.id, files.partial.stamp)
          if (transfer.blocked) throw Error('无法按当前进度续传，请重新确认下载量。')
          throw Error((result.error ?? '引擎下载未完成。').replaceAll('模型', '引擎'))
        }
      }
      const archive = await store.path(pack.id)
      signal.throwIfAborted()
      report('extracting')
      const runtime = await activate(home, pack, signal, async (folder) => {
        const progress = (n) => report('extracting', n)
        if (extract) await extract(archive, folder, signal, progress)
        else await unpack(exe, archive, folder, signal, progress)
        signal.throwIfAborted()
        report('validating')
      })
      // The installation is now committed. Never remove the selected original.
      active.controller = undefined
      await store.remove(pack.id).catch(() => {})
      return { ...runtime, device }
    })
  }
  async function remove(device, preferred, archiveOnly, confirm, release) {
    const current = slot(device, preferred)
    const { pack, archive, owner } = current
    if (archiveOnly ? !archive.file && !archive.partial : !owner) throw Error('没有可清理的专用文件。')
    return task(device, current, 'removing', async (signal) => {
      const target = archiveOnly ? downloads : installation(home, pack)
      if (!(await confirm(pack, target)) || closed) return
      signal.throwIfAborted()
      if (archiveOnly) {
        for (const kind of ['file', 'partial'])
          if (archive[kind]) await discardTarget(downloads, pack, kind, archive[kind])
      } else {
        await release()
        if (!closed) await discardInstallation(home, pack, owner)
      }
    })
  }
  function cancel() {
    if (!active?.controller) return
    active.controller.abort()
    store.cancel(active.job.edition)
    notify()
  }
  return {
    scan,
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
