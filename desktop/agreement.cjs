'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { tr } = require('./locale.cjs')
const { createHash, randomUUID } = require('node:crypto')

const url = 'stride://editor/agreement.html'
const channel = 'studio:agreement'
const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex')
const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

function readText(file) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file)).replace(/\r\n?/g, '\n')
  if (!text.trim() || text.includes('\0')) throw Error(tr('协议文件内容无效，请重新安装 ImageStride。'))
  return text
}
function termsAt(root) {
  const agreement = readText(path.join(root, 'USER_AGREEMENT.txt'))
  const license = readText(path.join(root, 'LICENSE'))
  return { agreement, license, agreementHash: sha256(agreement), licenseHash: sha256(license) }
}
function readRecord(file) {
  try {
    if (fs.statSync(file).size > 4096) return null
    const value = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (
      value?.schema === 1 &&
      value.accepted === true &&
      typeof value.version === 'string' &&
      value.version.length > 0 &&
      typeof value.acceptedAt === 'string' &&
      new Date(value.acceptedAt).toISOString() === value.acceptedAt &&
      /^[0-9a-f]{64}$/.test(value.agreementHash) &&
      /^[0-9a-f]{64}$/.test(value.licenseHash)
    )
      return value
  } catch {
    // First launch, unreadable or damaged records all require fresh consent.
  }
  return null
}
function save(file, record) {
  const staging = file + '.' + randomUUID()
  try {
    fs.writeFileSync(staging, JSON.stringify(record) + '\n', {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
      flush: true,
    })
    fs.renameSync(staging, file)
  } catch (error) {
    if (error.code !== 'EEXIST') {
      try {
        fs.unlinkSync(staging)
      } catch {}
    }
    throw error
  }
}
function pageFor(terms, updated) {
  const load = (file) => readText(path.join(__dirname, 'agreement', file))
  const nonce = randomUUID().replaceAll('-', '')
  const values = {
    nonce,
    labels: JSON.stringify(require('./agreement/en-US.json')).replaceAll('<', '\\u003c'),
    style: load('style.css'),
    script: load('gate.js'),
    title: updated ? '条款已更新' : '欢迎使用 ImageStride',
    context: updated ? '请重新阅读并确认更新后的条款。' : '首次使用前，请阅读以下两份文件。',
    agreement: escape(terms.agreement),
    license: escape(terms.license),
  }
  // Single substitution pass: document text is inert, including template syntax.
  const body = load('index.html').replace(/\{\{(\w+)\}\}/g, (_, key) => values[key])
  return new Response(body, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy':
        "default-src 'none'; script-src 'nonce-" +
        nonce +
        "'; style-src 'nonce-" +
        nonce +
        "'; base-uri 'none'; object-src 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  })
}

function createAgreement({ app, dir }) {
  const terms = termsAt(app.getAppPath())
  const file = path.join(dir, 'agreement.json')
  const previous = readRecord(file)
  let accepted =
    previous?.agreementHash === terms.agreementHash && previous?.licenseHash === terms.licenseHash
  return {
    url,
    get accepted() {
      return accepted
    },
    page() {
      return accepted ? new Response(null, { status: 404 }) : pageFor(terms, !!previous)
    },
    // Run before opening SQLite, registering editor IPC, reading requested
    // files, or creating a model service. Reuse the actual editor window.
    async require(win, ipcMain) {
      if (accepted) return true
      if (win.isDestroyed()) return false
      const wc = win.webContents
      return new Promise((resolve, reject) => {
        let settled = false
        function finish(ok, error) {
          if (settled) return
          settled = true
          ipcMain.removeHandler(channel)
          win.off('close', closed)
          win.off('closed', closed)
          wc.off('render-process-gone', crashed)
          if (error) reject(error)
          else resolve(ok)
        }
        function closed() {
          finish(false)
        }
        function crashed() {
          finish(false)
          if (!win.isDestroyed()) win.close()
        }
        ipcMain.handle(channel, (event, decision) => {
          if (
            settled ||
            win.isDestroyed() ||
            event.sender !== wc ||
            !event.senderFrame ||
            event.senderFrame !== wc.mainFrame ||
            event.senderFrame.url !== url ||
            typeof decision !== 'boolean'
          )
            throw Error(tr('无效的协议确认请求'))
          if (!decision) {
            finish(false)
            win.close()
            return true
          }
          try {
            save(file, {
              schema: 1,
              accepted: true,
              version: app.getVersion(),
              acceptedAt: new Date().toISOString(),
              agreementHash: terms.agreementHash,
              licenseHash: terms.licenseHash,
            })
          } catch {
            return false
          }
          accepted = true
          finish(true)
          return true
        })
        // Chromium can reject the initial navigation with ERR_FAILED (-2)
        // after "close" but before "closed". The editor is not open yet so
        // there is no save prompt that could cancel this close.
        win.once('close', closed)
        win.once('closed', closed)
        wc.once('render-process-gone', crashed)
        win.loadURL(url).catch((error) => {
          if (settled || win.isDestroyed()) return closed()
          finish(false, error)
        })
      })
    },
  }
}
module.exports = { createAgreement, termsAt }
