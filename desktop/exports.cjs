const fs = require('node:fs/promises')
const path = require('node:path')
const { isArrayBuffer, isUint8Array } = require('node:util/types')
const { crc32 } = require('node:zlib')

const pngMagic = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

// Check the structure of PNG and JPEG exports, including
// their end markers. The main process never needs to decode the full raster.
function isPng(data) {
  if (!data.subarray(0, 8).equals(pngMagic)) return false
  let pixels = false
  for (let offset = 8; offset + 12 <= data.length; ) {
    const size = data.readUInt32BE(offset)
    const end = offset + 8 + size
    if (end + 4 > data.length || crc32(data.subarray(offset + 4, end)) !== data.readUInt32BE(end))
      return false
    const tag = data.toString('latin1', offset + 4, offset + 8)
    if (offset === 8 && (tag !== 'IHDR' || size !== 13 || !data.readUInt32BE(16) || !data.readUInt32BE(20)))
      return false
    if (tag === 'IDAT' && size) pixels = true
    if (tag === 'IEND') return pixels && !size && end + 4 === data.length
    offset = end + 4
  }
  return false
}

function isJpeg(data) {
  if (data.length < 4 || data.readUInt16BE(0) !== 0xffd8 || data.readUInt16BE(data.length - 2) !== 0xffd9)
    return false
  let frame = false
  for (let offset = 2; offset + 4 <= data.length; ) {
    if (data[offset] !== 0xff) return false
    const tag = data[offset + 1]
    const length = data.readUInt16BE(offset + 2)
    if (length < 2 || offset + length + 2 > data.length - 2) return false
    if (tag >= 0xc0 && tag <= 0xc2) {
      if (length < 11 || !data.readUInt16BE(offset + 5) || !data.readUInt16BE(offset + 7)) return false
      frame = true
    }
    offset += length + 2
    if (tag === 0xda) return frame && length >= 8 && offset < data.length - 2
  }
  return false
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
    // Unpacked workers use isPng alone and don't load the TIFF writer.
    const valid = /^\.tiff?$/i.test(ext)
      ? require('./export-color.mjs').inspectOwnTiff(data)
      : ext.toLowerCase() === '.png' ? isPng(data) : isJpeg(data)
    if (!valid) throw new Error('图像数据不完整或与文件格式不符')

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

  async function revealExport(folder) {
    await requireFolder(folder)
    if (await shell.openPath(folder)) throw new Error('无法打开导出文件夹')
  }

  return { pickExportFolder, writeExport, revealExport }
}

module.exports = { createExporter, isPng, sameFile }
