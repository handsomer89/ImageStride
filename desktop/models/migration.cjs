'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { directoryAt, inspectFile, hashFile, libraryFolders, token, stable } = require('../generation/weights/files.cjs')
const {
  prepare, catalogs, identity, same, changed, conflict, noSpace,
} = require('./locations.cjs')
const bigint = { bigint: true }
const noLinks = new Set(['ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV', 'EMLINK'])
async function verified(entry, row, signal, checked) {
  if (!entry) return false
  const valid = entry.bytes === row.bytes && (await hashFile(entry, signal)) === row.sha256
  checked?.set(entry.path, { valid, stamp: entry.stamp })
  return valid
}

// Record the layout number, never an arbitrary path from the journal.
// A reused destination remains read-only, including during rollback.
function folders(kind, dir, row) {
  return kind === 'diffusion' ? [dir, ...libraryFolders(dir, row)] : [dir]
}

async function plan(store, kind, dir, migrate, rows, signal, checked) {
  const from = store.paths[kind]
  const moves = []
  const origin = migrate && await directoryAt(from)
  const sources = []
  if (origin) sources.push({ root: store.target(kind, from), policy: store.policy(kind) })
  // An upgraded library can still depend on private pre-upgrade downloads.
  // Only that fixed private path can supply a second source for a move.
  const home = path.join(store.profile, 'diffusion')
  if (migrate && kind === 'diffusion' && store.fallback === home && !same(home, dir)) {
    const privateId = await directoryAt(home)
    if (privateId) sources.push({ root: home, policy: store.policy(kind, home), privateId })
  }
  for (const row of rows) {
    signal.throwIfAborted()
    let match
    for (const [index, folder] of folders(kind, dir, row).entries()) {
      const entry = await inspectFile(path.join(folder, row.file), index === 0)
      if (await verified(entry, row, signal, checked)) {
        match = { reuse: index, destination: entry.stamp }
        break
      }
      if (entry && migrate && !index) throw Error(conflict)
    }
    for (const { root, policy, privateId } of sources) {
      const source = await inspectFile(path.join(root, row.file), true)
      if (!source || !policy.owns(source) || !await verified(source, row, signal)) continue
      moves.push({ file: row.file, source: source.stamp, privateId, ...match })
      break
    }
  }
  return { moves, origin }
}

const sourceDir = (store, tx, move) => move.privateId && tx.kind === 'diffusion'
  ? path.join(store.profile, 'diffusion') : tx.from
const sameDevice = (move, target) => move.source.split('/')[0] === target.split('/')[0]

async function checkSpace(dir, bytes) {
  const volume = await fs.statfs(dir)
  if (volume.bavail * volume.bsize < bytes) throw Error(noSpace)
}

// A transaction contains only catalogue names. The old path remains selected
// until every destination exists and has been checked. A newly created link
// shares an already verified inode. Other volumes need a second full hash.
async function transfer(store, tx, move, row, signal) {
  const { to } = tx
  const src = path.join(sourceDir(store, tx, move), move.file)
  const dest = path.join(to, move.file)
  if ((await inspectFile(src, true))?.stamp !== move.source || await directoryAt(to) !== tx.target)
    throw Error(changed)
  if (sameDevice(move, tx.target)) {
    try {
      await fs.link(src, dest) // exclusive, no rename-over-existing window
      return
    } catch (error) {
      if (!noLinks.has(error.code)) throw error
      await checkSpace(to, row.bytes)
    }
  }
  const temp = path.join(to, '.imagestride-' + randomUUID() + '.tmp')
  const out = await fs.open(temp, 'wx', 0o600)
  try {
    move.temp = path.basename(temp)
    move.copy = identity(token(await out.stat(bigint)))
    store.save({ migration: tx })
    const input = await fs.open(src, 'r')
    try {
      if (token(await input.stat(bigint)) !== move.source) throw Error(changed)
      const buffer = Buffer.allocUnsafe(Math.min(1024 * 1024, row.bytes))
      let left = row.bytes
      while (left) {
        signal.throwIfAborted()
        const { bytesRead } = await input.read(buffer, 0, Math.min(left, buffer.length))
        if (!bytesRead) throw Error(changed)
        await out.writeFile(buffer.subarray(0, bytesRead), { signal })
        left -= bytesRead
      }
    } finally {
      await input.close()
    }
    await out.sync()
  } finally {
    try {
      const id = identity(token(await out.stat(bigint)))
      if (id !== move.copy) {
        move.copy = id
        store.save({ migration: tx })
      }
    } finally {
      await out.close()
    }
  }
  const staged = await inspectFile(temp, true)
  if (!staged || identity(staged.stamp) !== move.copy || !await verified(staged, row, signal)) throw Error(changed)
  move.copiedStamp = staged.stamp
  signal.throwIfAborted()
  try {
    await fs.link(temp, dest)
  } catch (error) {
    if (!noLinks.has(error.code)) throw error
    // Filesystems without hard links have no portable no-replace rename.
    // Keep exclusive creation and verify the published bytes on these too.
    await checkSpace(to, row.bytes)
    await fs.copyFile(temp, dest, fs.constants.COPYFILE_EXCL)
    const entry = await inspectFile(dest, true)
    move.fallback = entry.stamp
    store.save({ migration: tx })
    if (!await verified(entry, row, signal)) throw Error(changed)
  }
  const stagedNow = await inspectFile(temp, false)
  if (stable(stagedNow.stamp) !== stable(staged.stamp)) throw Error(changed)
  await fs.unlink(temp)
}

async function pair(store, tx, move, row) {
  const source = await inspectFile(path.join(sourceDir(store, tx, move), row.file), false)
  const folder = folders(tx.kind, tx.to, row)[move.reuse ?? 0]
  const dest = await inspectFile(path.join(folder, row.file), false)
  if (move.reuse != null) {
    if (!source || !dest || source.stamp !== move.source || dest.stamp !== move.destination) throw Error(changed)
    return { source, dest }
  }
  const linked = !move.copy
  if (!source || !dest || source.bytes !== row.bytes || dest.bytes !== row.bytes ||
    (linked ? stable(source.stamp) !== stable(move.source) || source.stamp !== dest.stamp :
      source.stamp !== move.source || (move.fallback ? dest.stamp !== move.fallback : identity(dest.stamp) !== move.copy)))
    throw Error(changed)
  if (move.copiedStamp && !move.fallback && stable(dest.stamp) !== stable(move.copiedStamp)) throw Error(changed)
  if (move.destination && dest.stamp !== move.destination) throw Error(changed)
  return { source, dest }
}

// On restart, undo an interrupted transfer, or finish committed cleanup.
// A missing, linked, replaced or unrecognised file is never removed by name.
async function finish(store, tx, rows, recovery = false) {
  let retained = false
  const retry = []
  const removed = new Set()
  const { from, to, kind, committed } = tx
  if (!same(store.paths[kind], committed ? to : from)) throw Error(changed)
  store.target(kind, committed ? from : to)
  for (const move of tx.moves) {
    if (!committed && move.reuse != null) continue
    let verifiedPair = false
    try {
      const row = rows.find((r) => r.file === move.file)
      const root = sourceDir(store, tx, move)
      if (!row || await directoryAt(root) !== (move.privateId ?? tx.origin) || await directoryAt(to) !== tx.target)
        throw Error(changed)
      if (!committed && move.temp && /^\.imagestride-[a-f0-9-]{36}\.tmp$/.test(move.temp)) {
        const temp = await inspectFile(path.join(to, move.temp), false)
        if (temp && identity(temp.stamp) === move.copy) await fs.unlink(temp.path)
      }
      const file = path.join(committed ? root : to, row.file)
      if (!await inspectFile(file, false)) continue
      const { source, dest } = await pair(store, tx, move, row)
      if (committed && !store.policy(kind, root).owns(source)) throw Error(changed)
      if (recovery && !await verified(dest, row)) throw Error(changed)
      const info = await fs.lstat(file, bigint)
      if (!info.isFile() || info.nlink !== (move.copy || move.reuse != null ? 1n : 2n) ||
        token(info) !== (committed ? source : dest).stamp) throw Error(changed)
      verifiedPair = true
      await fs.unlink(file)
      if (committed) removed.add(file)
    } catch {
      retained = true
      // Keep the journal if a locked file prevented a verified unlink.
      // A replacement, on the other hand, must never be deleted later.
      if (verifiedPair) retry.push(move)
    }
  }
  const owned = store.data.owned.filter((item) => !removed.has(path.join(item.dir, item.file)))
  store.save({ owned, migration: retry.length ? { ...tx, moves: retry } : undefined })
  return retained
}

async function recoverPublication(store, ticket, catalogs) {
  const { kind, name, part, id } = ticket
  const row = catalogs[kind]?.find((row) => row.file === name)
  const prefix = '.' + name + '.part'
  if (!row || !(part === prefix || (part.startsWith(prefix + '.') &&
      /^[0-9a-f-]{36}$/.test(part.slice(prefix.length + 1))))) return
  const dir = store.paths[kind]
  store.target(kind, dir)
  const file = path.join(dir, name)
  const entry = await inspectFile(file, false)
  if (!entry || identity(entry.stamp) !== id || !await verified(entry, row)) return
  const staged = await inspectFile(path.join(dir, part), false)
  if (staged?.stamp === entry.stamp) {
    const info = await fs.lstat(staged.path, bigint)
    if (info.nlink !== 2n || token(info) !== entry.stamp) return
    await fs.unlink(staged.path)
  }
  const result = await inspectFile(file, true)
  if (result && stable(result.stamp) === stable(entry.stamp))
    store.policy(kind).complete(file, await fs.lstat(file, bigint))
}

async function recover(store, rows = catalogs) {
  for (const item of store.data.publishing ?? []) await recoverPublication(store, item, rows)
  const tx = store.data.migration
  if (tx) await finish(store, tx, rows[tx.kind], true)
}

async function relocate(store, kind, dir, migrate, signal, rows = catalogs[kind]) {
  if (store.data.migration || store.data.publishing?.length) await recover(store)
  if (store.data.migration) throw Error(changed)
  const to = store.target(kind, dir)
  const from = store.paths[kind]
  if (same(from, to)) return { checked: new Map() }
  signal.throwIfAborted()
  const target = await prepare(to)
  const checked = new Map()
  const { moves, origin } = await plan(store, kind, to, migrate, rows, signal, checked)
  const copies = moves.filter(move => move.reuse == null)
  const byName = new Map(rows.map(row => [row.file, row]))
  const tx = { kind, from, to, origin, target, moves }
  const paths = { ...store.paths, [kind]: to }
  const crossVolume = copies.filter(move => !sameDevice(move, target))
  if (crossVolume.length)
    await checkSpace(to, crossVolume.reduce((sum, m) => sum + byName.get(m.file).bytes, 0))
  signal.throwIfAborted()
  if (moves.length) store.save({ migration: tx })
  try {
    for (const move of copies) {
      signal.throwIfAborted()
      await transfer(store, tx, move, byName.get(move.file), signal)
    }
    let owned = store.data.owned
    for (const move of copies) {
      const { dest } = await pair(store, tx, move, byName.get(move.file))
      move.destination = dest.stamp
      owned = store.add(owned, kind, to, move.file, dest.stamp)
    }
    for (const [file, item] of checked) {
      if (item.valid && (await inspectFile(file, false))?.stamp !== item.stamp) throw Error(changed)
    }
    if (await directoryAt(to) !== target || (moves.length && await directoryAt(from) !== origin)) throw Error(changed)
    signal.throwIfAborted()
    const publishing = store.data.publishing?.filter((ticket) => ticket.kind !== kind)
    store.save({ paths, owned, publishing, migration: moves.length ? { ...tx, committed: true } : undefined })
  } catch (error) {
    if (moves.length) await finish(store, tx, rows)
    throw error
  }
  const retained = moves.length ? await finish(store, store.data.migration, rows).catch(() => true) : false
  for (const move of copies) {
    const file = path.join(to, move.file)
    const entry = await inspectFile(file, true).catch(() => null)
    if (entry && stable(entry.stamp) === stable(move.destination))
      checked.set(file, { stamp: entry.stamp, valid: true })
  }
  return { checked, retained }
}

module.exports = { relocate, recover }
