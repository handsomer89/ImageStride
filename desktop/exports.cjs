const fs = require('node:fs/promises')
const path = require('node:path')
const { isArrayBuffer, isUint8Array } = require('node:util/types')
const { crc32 } = require('node:zlib')

const pngMagic = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

// A validator asks for at most 64 KiB at a time. IPC boundaries are unrelated
// to PNG chunks, JPEG segments, and the TIFF header/strip table.
function* validate(ext, total) {
  if (/^\.tiff?$/i.test(ext)) {
    const prefix = yield Math.min(65536, total)
    return !!require('./export-color.mjs').inspectTiffHeader(prefix, total)
  }
  if (ext.toLowerCase() === '.png') {
    if (!(yield 8).equals(pngMagic)) return false
    let pixels = false
    for (let offset = 8; offset + 12 <= total;) {
      const header = yield 8
      const size = header.readUInt32BE()
      const tag = header.toString('latin1', 4)
      if (offset + size + 12 > total || (offset === 8 && (tag !== 'IHDR' || size !== 13))) return false
      let crc = crc32(header.subarray(4))
      for (let left = size; left > 0;) {
        const part = yield Math.min(65536, left)
        if (offset === 8 && (!part.readUInt32BE(0) || !part.readUInt32BE(4))) return false
        crc = crc32(part, crc)
        left -= part.length
      }
      if (crc !== (yield 4).readUInt32BE()) return false
      offset += size + 12
      if (tag === 'IDAT' && size) pixels = true
      if (tag === 'IEND') return pixels && !size && offset === total
    }
    return false
  }
  if ((yield 2).readUInt16BE() !== 0xffd8) return false
  let frame = false
  for (let offset = 2; offset + 4 <= total;) {
    const header = yield 4
    const length = header.readUInt16BE(2)
    if (header[0] !== 0xff || length < 2 || offset + length + 2 > total - 2) return false
    const segment = length > 2 ? yield length - 2 : null
    if (header[1] >= 0xc0 && header[1] <= 0xc2) {
      if (length < 11 || !segment.readUInt16BE(1) || !segment.readUInt16BE(3)) return false
      frame = true
    }
    offset += length + 2
    if (header[1] === 0xda) {
      if (!frame || length < 8 || offset >= total - 2) return false
      while (offset < total - 2) offset += (yield Math.min(65536, total - 2 - offset)).length
      return (yield 2).readUInt16BE() === 0xffd9
    }
  }
  return false
}

function validator(ext, total) {
  const checks = validate(ext, total)
  let next = checks.next()
  let pending, filled = 0
  return (chunk, final) => {
    for (let at = 0; at < chunk.length && !next.done;) {
      const count = Math.min(next.value - filled, chunk.length - at)
      if (count === next.value) next = checks.next(chunk.subarray(at, at + count))
      else {
        pending ??= Buffer.allocUnsafe(next.value)
        chunk.copy(pending, filled, at, at + count)
        filled += count
        if (filled === next.value) {
          next = checks.next(pending)
          filled = 0
          pending = undefined
        }
      }
      at += count
    }
    return next.done ? next.value : !final
  }
}

function isPng(data) {
  return validator('.png', data.length)(data, true)
}

function checkedName(name) {
  if (typeof name !== 'string' || !name.isWellFormed() || name.length > 210 || /[\x00-\x1f<>:"/\\|?*]/.test(name))
    throw new Error('无效的导出文件名')
  const ext = path.extname(name)
  const stem = name.slice(0, -ext.length)
  const device = stem.split('.')[0].trim()
  if (
    !/^\.(jpe?g|png|tiff?)$/i.test(ext) ||
    !device ||
    /[ .]$/.test(stem) ||
    /^(con|conin\$|conout\$|aux|nul|prn|clock\$|com[\d¹²³]|lpt[\d¹²³])$/i.test(device)
  )
    throw new Error('无效的导出文件名')
  return { ext, stem }
}

// Allow room for the actual collision suffix and extension. Count UTF-8 bytes
// on POSIX volumes without splitting a Unicode code point.
function exportName(stem, ext, n) {
  const tail = (n === 1 ? '' : '_' + n) + ext
  let remaining = 255 - Buffer.byteLength(tail)
  if (process.platform === 'win32' || Buffer.byteLength(stem) <= remaining) return stem + tail
  let prefix = ''
  for (const char of stem) {
    remaining -= Buffer.byteLength(char)
    if (remaining < 0) break
    prefix += char
  }
  return prefix.replace(/[ .]+$/, '') + tail
}

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs
}

function createExporter({ dialog, shell, window }) {
  // The renderer may only echo the latest picker result. Check both the path
  // and the directory identity again in case it was moved or replaced.
  let selected
  async function requireFolder(folder) {
    const choice = selected
    if (!choice || choice.folder !== folder) throw new Error('请先选择导出文件夹')
    const real = await fs.realpath(folder).catch(() => null)
    const info = real === folder && (await fs.lstat(folder, { bigint: true }).catch(() => null))
    if (!info || !info.isDirectory() || !sameFile(choice.info, info) || choice !== selected)
      throw new Error('导出文件夹已变更，请重新选择')
  }

  async function pickExportFolder() {
    const { tr } = require('./locale.cjs')
    const { canceled, filePaths } = await dialog.showOpenDialog(window, {
      title: tr('选择导出文件夹'),
      buttonLabel: tr('选择文件夹'),
      properties: ['openDirectory'],
    })
    if (canceled || !filePaths.length) return null
    const { localPath } = require('./originals/relocate.cjs')
    if (!localPath(filePaths[0])) throw new Error('请选择文件夹')
    const folder = await fs.realpath(filePaths[0])
    if (!localPath(folder)) throw new Error('请选择文件夹')
    const info = await fs.lstat(folder, { bigint: true })
    if (!info.isDirectory()) throw new Error('请选择文件夹')
    selected = { folder, info }
    return folder
  }

  async function writeExport(folder, name, bytes) {
    const { ext, stem } = checkedName(name)
    if (!isUint8Array(bytes)) throw new Error('需要图像字节数据')
    // IPC already cloned the buffer. Never borrow shared memory that could
    // change between validation and the exclusive write.
    const data = isArrayBuffer(bytes.buffer)
      ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : Buffer.from(bytes)
    if (!validator(ext, data.length)(data, true)) throw invalid()

    for (let n = 1; ; n++) {
      await requireFolder(folder)
      const filename = exportName(stem, ext, n)
      const target = path.join(folder, filename)
      // Exclusive creation handles simultaneous exports and existing symlinks
      // without ever opening the existing file for writing.
      let file
      try {
        file = await fs.open(target, 'wx', 0o600)
      } catch (error) {
        if (error.code === 'EEXIST') continue
        throw new Error('无法创建文件，请检查文件夹权限及路径长度')
      }
      let created
      try {
        created = await file.stat({ bigint: true })
        await file.writeFile(data)
        await file.close()
        return filename
      } catch {
        await file.close().catch(() => {})
        // Remove an incomplete file only when it is still the one we created.
        const partial = await fs.lstat(target, { bigint: true }).catch(() => null)
        if (created && partial && sameFile(created, partial)) await fs.unlink(target).catch(() => {})
        throw new Error('写入失败，请检查磁盘空间及文件夹权限')
      }
    }
  }

  const invalid = () => Error('图像数据不完整或与文件格式不符')
  const failed = () => Error('写入失败，请检查磁盘空间及文件夹权限')
  let active, operation
  async function remove(entry) {
    clearTimeout(entry.timer)
    await entry.file?.close().catch(() => {})
    if (entry.info) {
      const info = await fs.lstat(entry.temp, { bigint: true }).catch(() => null)
      if (info && sameFile(info, entry.info)) await fs.unlink(entry.temp).catch(() => {})
    }
    active = undefined
  }

  async function publish(entry) {
    await entry.file.sync()
    await entry.file.close()
    for (let n = 1; ; n++) {
      await requireFolder(entry.folder)
      const info = await fs.lstat(entry.temp, { bigint: true })
      if (!sameFile(info, entry.info) || !info.isFile() || info.size !== BigInt(entry.total) || info.nlink !== 1n)
        throw invalid()
      const filename = exportName(entry.stem, entry.ext, n)
      const target = path.join(entry.folder, filename)
      try {
        // Unlike rename, link cannot replace a concurrent export or symlink.
        try {
          await fs.link(entry.temp, target)
        } catch (error) {
          if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EINVAL', 'EXDEV'].includes(error.code)) throw error
          // FAT and some network volumes have no hard links. Still never overwrite.
          await fs.copyFile(entry.temp, target, require('node:fs').constants.COPYFILE_EXCL)
        }
        return filename
      } catch (error) {
        if (error.code !== 'EEXIST') throw failed()
      }
    }
  }

  async function step(part) {
    if (part?.op === 'open') {
      const { folder, name, size } = part
      if (active || !Number.isSafeInteger(size) || size < 4 || size > 1024 ** 3) throw invalid()
      const { ext, stem } = checkedName(name)
      await requireFolder(folder)
      const entry = active = {
        id: crypto.randomUUID(), temp: path.join(folder, '.imagestride-' + crypto.randomUUID() + '.part'),
        folder, ext, stem, total: size, count: 0, valid: validator(ext, size),
      }
      try {
        entry.file = await fs.open(entry.temp, 'wx', 0o600)
        entry.info = await entry.file.stat({ bigint: true })
        return entry.id
      } catch {
        await remove(entry)
        throw failed()
      }
    }
    const entry = active
    if (!entry || part?.id !== entry.id) throw invalid()
    clearTimeout(entry.timer)
    try {
      if (part.op === 'append') {
        const { bytes } = part
        if (!isUint8Array(bytes) || !isArrayBuffer(bytes.buffer) || !bytes.length ||
          bytes.buffer.byteLength > 4 * 1024 ** 2 || entry.count + bytes.length > entry.total) throw invalid()
        const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        entry.count += bytes.length
        if (!entry.valid(data, entry.count === entry.total)) throw invalid()
        await requireFolder(entry.folder)
        await entry.file.writeFile(data).catch(() => { throw failed() })
        return entry.id
      }
      if (part.op === 'abort') return ''
      if (part.op !== 'finish' || entry.count !== entry.total) throw invalid()
      return await publish(entry)
    } catch (error) {
      if (part.op === 'append') await remove(entry)
      throw error.code ? failed() : error
    } finally {
      if (part.op !== 'append') await remove(entry)
    }
  }

  async function writePart(part) {
    if (operation) throw invalid()
    try {
      operation = step(part)
      return await operation
    } finally {
      operation = undefined
      if (active) {
        clearTimeout(active.timer)
        active.timer = setTimeout(() => { void close() }, 90000)
        active.timer.unref()
      }
    }
  }

  async function close() {
    await operation?.catch(() => {})
    if (active) await writePart({ op: 'abort', id: active.id }).catch(() => {})
  }

  async function revealExport(folder) {
    await requireFolder(folder)
    if (await shell.openPath(folder)) throw new Error('无法打开导出文件夹')
  }

  return { pickExportFolder, writeExport, revealExport, writePart, close, get busy() { return !!active || !!operation } }
}

module.exports = { createExporter, isPng, sameFile }
