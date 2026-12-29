'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { localPath } = require('../originals/relocate.cjs')
const { inside } = require('../generation/weights/files.cjs')
const { language } = require('../locale.cjs')

const extension = '.isproject'
const invalid = '项目目录无效'
const same = (a, b) => !path.relative(a, b)
const device = /^(con|conin\$|conout\$|aux|nul|prn|clock\$|com[\d¹²³]|lpt[\d¹²³])$/i

// The same name should work on a USB drive, including when the next editor
// is on Windows. Leave room for SQLite's journal and the collision suffix.
function projectName(value, suffix = '') {
  if (typeof value !== 'string') throw Error(invalid)
  let stem = value.toWellFormed().normalize('NFC').trim().replace(/[\x00-\x1f<>:"/\\|?*]/g, '_')
    .replace(/(?:\.isproject[. ]*)+$/i, '').replace(/^[. ]+|[. ]+$/g, '')
  if (!stem) stem = language() === 'en-US' ? 'New project' : '新项目'
  if (device.test(stem.split('.')[0].trim())) stem = '_' + stem
  let name = ''
  for (const char of stem) {
    if (name.length + char.length + suffix.length > 80 || Buffer.byteLength(name + char + suffix) > 220) break
    name += char
  }
  return name.replace(/[. ]+$/, '') + suffix
}

function writable(folder) {
  fs.accessSync(folder, fs.constants.W_OK | fs.constants.X_OK)
  // On Windows access(W_OK) does not evaluate directory ACLs. Only probe
  // the selected destination, never a photo or a user-supplied filename.
  if (process.platform !== 'win32') return
  const probe = path.join(folder, '.imagestride-' + randomUUID())
  const fd = fs.openSync(probe, 'wx', 0o600)
  let created
  try {
    created = fs.fstatSync(fd, { bigint: true })
  } finally {
    fs.closeSync(fd)
  }
  const check = fs.lstatSync(probe, { bigint: true })
  if (!check.isFile() || check.dev !== created.dev || check.ino !== created.ino || check.size) throw Error(invalid)
  fs.unlinkSync(probe)
}

function createDestinations({ profile, install, root, documents, windows }) {
  const reserved = [profile, install]
  if (windows && path.basename(install).toLowerCase() === 'app') {
    for (const name of ['cache', 'engines']) reserved.push(path.join(path.dirname(install), name))
  }
  function destination(directory) {
    if (!localPath(directory)) throw Error(invalid)
    const folder = path.resolve(directory)
    if (reserved.some(base => inside(base, folder))) throw Error(invalid)
    return folder
  }

  // Accept the root of a removable volume. Walk parents before creating
  // anything to avoid following a junction into app, cache or userData.
  function validate(directory, create = false) {
    const folder = destination(directory)
    let cursor = path.parse(folder).root
    for (const part of folder.slice(cursor.length).split(path.sep)) {
      if (!part) continue
      cursor = path.join(cursor, part)
      const info = fs.lstatSync(cursor, { throwIfNoEntry: false })
      if (!info && create) {
        const parent = path.dirname(cursor)
        if (!same(parent, fs.realpathSync.native(parent))) throw Error(invalid)
        fs.mkdirSync(cursor, { mode: 0o700 })
      } else if (!info?.isDirectory()) throw Error(invalid)
    }
    if (!same(folder, fs.realpathSync.native(folder))) throw Error(invalid)
    writable(folder)
    return folder
  }

  const documentsFolder = path.join(documents, 'ImageStride', 'Projects')
  function migrationDirectory() {
    // The cache/engine layout can fall back independently of projects. Only
    // fall back for an unsuitable or read-only install, never a full target.
    const parent = require('../storage.cjs').resourceRoot(profile, install, windows)
    if (!same(parent, profile)) {
      try { validate(parent) } catch (error) {
        if (['EROFS', 'EACCES', 'EPERM'].includes(error.code) || error.message === invalid) return documentsFolder
      }
      return path.join(parent, 'projects')
    }
    return documentsFolder
  }
  function prepareDefault() {
    if (windows && !same(root, profile)) {
      try { return validate(path.join(root, 'projects'), true) } catch {}
    }
    return validate(documentsFolder, true)
  }

  function defaultDirectory() {
    try { return prepareDefault() } catch { return documentsFolder }
  }

  function filename(directory, name) {
    return path.join(destination(directory), projectName(name) + extension)
  }

  // A suggestion is not a reservation. The writer still creates exclusively.
  // Don't scan a potentially large folder of originals for a handful of names.
  function available(directory, name, names = []) {
    const existing = new Set(names.map(n => projectName(n).toLowerCase()))
    for (let n = 1; ; n++) {
      const candidate = projectName(name, n === 1 ? '' : ' (' + n + ')')
      if (existing.has(candidate.toLowerCase())) continue
      const file = filename(directory, candidate)
      if (!['', '-journal', '-wal', '-shm', '.lock'].some(s => fs.lstatSync(file + s, { throwIfNoEntry: false })))
        return candidate
    }
  }

  function suggest(paths, firstValidFile, fallbackDirectory, names, initialName) {
    let name = initialName ?? ''
    let directory
    if (paths.length && paths.every(file => localPath(file))) {
      const first = paths[0]
      const parent = path.dirname(first)
      const together = paths.every(file => same(path.dirname(file), parent))
      // Use the picker/drop order for directories and the first successful
      // decode for photos. Only one stat is needed even for a 500-photo drop.
      if (firstValidFile) name = path.parse(firstValidFile).name
      try {
        const folder = fs.lstatSync(first, { throwIfNoEntry: false })?.isDirectory()
        if (folder) name = path.basename(first) || name
        if (together) directory = validate(folder && paths.length === 1 ? first : parent)
      } catch {} // Unplugged, inaccessible or read-only source.
    }
    if (!directory) {
      try { directory = validate(fallbackDirectory) } catch {
        try { directory = prepareDefault() } catch {
          // Don't touch files inside an invalid fallback (e.g. a junction).
          // The user can still browse for another folder in the dialog.
          return { directory: documentsFolder, name: projectName(name) }
        }
      }
    }
    return { directory, name: available(directory, name, names) }
  }
  return { migrationDirectory, defaultDirectory, validate, suggest, available, filename }
}

module.exports = { createDestinations }
