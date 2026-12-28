'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { tr } = require('../locale.cjs')
const events = require('./events.cjs')

const issues = 'https://github.com/handsomer89/ImageStride/issues'
const rendererEvents = new Set([
  'renderer.error', 'renderer.rejection', 'app.failed',
  'import.start', 'import.done', 'import.failed', 'export.start', 'export.failed', 'export.done',
  'preview.failed', 'preview.limited', 'vision.done', 'vision.failed',
  'precision.preview', 'precision.output', 'precision.failed', 'precision.limited',
])

function rendererEvent(name, fields) {
  if (!rendererEvents.has(name) || !fields || typeof fields !== 'object') return
  // Only the main process can attach version, hardware and process fields.
  const { code, backend, fallback, model, count, failed, ms, megapixels, reason, noise, cancelled, format } = fields
  events.record(name, { code, backend, fallback, model, count, failed, ms, megapixels, reason, noise, cancelled, format })
}

const instructions = `ImageStride · 复现说明 / Reproduction notes
请先检查诊断包，确认愿意公开的内容，再手动附到 GitHub Issues。无需提交照片、项目、提示词或私人路径。
Review before sharing. GitHub Issues are public. Never attach private photos, projects, prompts or paths.

操作步骤 / Steps:
预期结果 / Expected:
实际结果 / Actual:
发生时间和时区 / Time and time zone:
是否每次出现 / Frequency:

events.jsonl · at = Unix ms, repeat = occurrence count, ms = longest observed duration in the group.
system.txt · 本次设备摘要 / Current system summary. Logs can be incomplete after a crash.
`

async function archive() {
  const { zip, strToU8 } = require('fflate')
  const lines = await events.snapshot()
  const files = {
    'events.jsonl': strToU8(lines.length ? lines.join('\n') + '\n' : ''),
    'system.txt': strToU8(events.summary().join('\n') + '\n'),
    'README.txt': strToU8(instructions),
  }
  // fflate offloads large streams. Only these three in-memory entries exist.
  return new Promise((resolve, reject) => {
    zip(files, { level: 1 }, (error, data) => error ? reject(error) : resolve(data))
  })
}

function diagnosticsBridge({ app, win, dialog, shell }) {
  let running = false
  async function save() {
    const name = 'ImageStride-diagnostics-' + new Date().toISOString().replace(/[:.]/g, '-') + '.zip'
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: tr('导出诊断包'),
      defaultPath: path.join(app.getPath('downloads'), name),
      filters: [{ name: 'ZIP', extensions: ['zip'] }],
    })
    if (canceled || !filePath) return 'canceled'
    // Never overwrite another file or follow an existing link.
    const file = /\.zip$/i.test(filePath) ? filePath : filePath + '.zip'
    const data = await archive()
    const handle = await fs.open(file, 'wx', 0o600)
    try {
      try {
        await handle.writeFile(data)
      } finally {
        await handle.close()
      }
    } catch (error) {
      await fs.unlink(file).catch(() => {})
      throw error
    }
    try { shell.showItemInFolder(file) } catch {}
    return 'saved'
  }
  return async (action = 'status') => {
    if (action === 'status') return events.status()
    if (running) return { ...events.status(), result: 'failed' }
    running = true
    try {
      switch (action) {
        case 'view': {
          const lines = await events.snapshot(100)
          return { ...events.status(), summary: events.summary(), events: lines }
        }
        case 'enable':
        case 'disable':
          events.verbose(action === 'enable')
          break
        case 'clear':
          if (!(await events.clear())) return { ...events.status(), result: 'failed' }
          break
        case 'export': {
          const result = await save()
          return { ...events.status(), result }
        }
        case 'issues':
          await shell.openExternal(issues)
          break
        default:
          return { ...events.status(), result: 'failed' }
      }
      return events.status()
    } catch {
      return { ...events.status(), result: 'failed' }
    } finally {
      running = false
    }
  }
}

module.exports = { diagnosticsBridge, rendererEvent }
