import { presetFileLimit, presetFileVersion, parsePresetFile, serializePreset, readPresetFile } from '../presetFiles.ts'
import { mainFolder, validLabel, type Entry } from './library.ts'

export const itemLimit = 128
export const byteLimit = 8 * presetFileLimit
const utf8 = new TextEncoder()
const decode = (data: BufferSource) => new TextDecoder('utf-8', { fatal: true }).decode(data)
async function checksum(data: Uint8Array<ArrayBuffer>) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function check(ok: unknown, message = '预设包格式无效'): asserts ok {
  if (!ok) throw Error(message)
}
function exact(value: unknown, fields: string[]): asserts value is Record<string, unknown> {
  check(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).length === fields.length &&
      fields.every((k) => Object.hasOwn(value, k)),
  )
}
function count(n: number) {
  check(n >= 1 && n <= itemLimit, '一次可分享或导入 1–128 款预设。')
}
function size(n: number) {
  check(n <= byteLimit, '单个预设包和多文件总大小不能超过 8 MiB。')
}

// Every entry makes a round trip through the same allowlist as an ISLOOK
// file. No source image, private project identifier or display state goes out.
export async function serializePack(entries: Entry[]) {
  count(entries.length)
  let total = 0
  const payload = entries.map(({ preset, folder = mainFolder }) => {
    check(validLabel(folder), '请使用有效的分类名。')
    const clean = JSON.parse(serializePreset(preset)).preset
    const row = { folder, preset: clean }
    total += utf8.encode(JSON.stringify(row)).length
    size(total)
    return row
  })
  const sha256 = await checksum(utf8.encode(JSON.stringify(payload)))
  const text = JSON.stringify({ format: 'ImageStridePack', version: presetFileVersion, sha256, entries: payload })
  size(utf8.encode(text).length)
  return text
}

export async function parsePack(text: string): Promise<Entry[]> {
  size(text.length)
  size(utf8.encode(text).length)
  let raw: unknown
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw Error('无法解析预设包。')
  }
  exact(raw, ['format', 'version', 'sha256', 'entries'])
  check(raw.format === 'ImageStridePack' && raw.version === presetFileVersion, '尚不支持此预设包版本。')
  check(Array.isArray(raw.entries))
  count(raw.entries.length)
  check(typeof raw.sha256 === 'string' && /^[a-f0-9]{64}$/.test(raw.sha256))
  let payload: string
  try {
    payload = JSON.stringify(raw.entries)
  } catch {
    throw Error('预设包结构无效。')
  }
  check((await checksum(utf8.encode(payload))) === raw.sha256, '预设包校验失败，请检查文件是否完整。')
  return raw.entries.map((row) => {
    exact(row, ['folder', 'preset'])
    check(validLabel(row.folder), '预设分类名无效。')
    // Parsing, rather than re-exporting, also rejects a foreign LUT library ID.
    const content = JSON.stringify({ format: 'ImageStride', version: presetFileVersion, preset: row.preset })
    const { preset } = parsePresetFile('entry.islook', content)
    return { folder: row.folder, preset }
  })
}

export async function readFiles(files: File[]) {
  check(files.length > 0 && files.length <= 64, '一次最多选择 64 个文件。')
  size(files.reduce((sum, f) => sum + f.size, 0))
  const entries: Entry[] = []
  const warnings: string[] = []
  const failures: string[] = []
  let xmp = 0,
    skipped = 0
  for (const file of files) {
    try {
      if (/\.ispack$/i.test(file.name)) {
        entries.push(...(await parsePack(decode(await file.arrayBuffer()))))
      } else {
        const result = await readPresetFile(file)
        entries.push({ preset: result.preset })
        if (result.xmp) xmp++
        const notices = result.notes.slice()
        if (result.skipped.length) {
          skipped += result.skipped.length
          notices.push(
            '已跳过 ' + result.skipped.slice(0, 20).join('、') + (result.skipped.length > 20 ? ' 等' : ''),
          )
        }
        if (notices.length) warnings.push(file.name + ' · ' + notices.join(' '))
      }
    } catch (e) {
      failures.push(file.name + ' · ' + (e instanceof Error ? e.message : '读取失败'))
    }
    if (entries.length > itemLimit) count(entries.length)
  }
  return { entries, failures, warnings, xmp, skipped }
}
