const https = require('node:https')
const { randomUUID } = require('node:crypto')

// Never inherit the global agent, including when NODE_USE_ENV_PROXY is enabled.
// This controls the application layer, not routing by a system-wide VPN.
const directAgent = new https.Agent({ keepAlive: false, proxyEnv: {} })
const redirects = new Set([301, 302, 303, 307, 308])
let systemSession

function endpoint(raw, parent) {
  if (typeof raw !== 'string' || !raw || /[\x00-\x1f\x7f]/.test(raw))
    throw Error('仅允许使用不含凭据的 HTTPS 模型地址')
  const url = new URL(raw, parent)
  if (url.protocol !== 'https:' || url.port || url.username || url.password)
    throw Error('仅允许使用不含凭据的 HTTPS 模型地址')
  return url
}

function allowed(source, next) {
  const original = new URL(source.url).hostname
  const host = next.hostname
  if (host === original || (Array.isArray(source.redirectHosts) && source.redirectHosts.includes(host))) return true
  if (original === 'www.modelscope.cn')
    return host.endsWith('.modelscope.cn') || host === 'modelscope.oss-cn-beijing.aliyuncs.com'
  if (original === 'hf-mirror.com' || original === 'huggingface.co')
    return ['hf-mirror.com', 'huggingface.co', 'hf.co'].some(
      (domain) => host === domain || host.endsWith('.' + domain),
    )
  return false
}

function direct(url, { headers, signal }) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, { agent: directAgent, headers, signal }, resolve)
    request.on('error', reject)
  })
}

// Only used after every direct source failed and the user opted in. A separate,
// memory-only Electron partition keeps browser cookies and default routes out.
async function viaSystem(url, { headers, signal }) {
  const { net, session } = require('electron')
  if (!systemSession) {
    const isolated = session.fromPartition('model-download-' + randomUUID(), { cache: false })
    await isolated.setProxy({ mode: 'system' })
    systemSession = isolated
  }
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const request = net.request({
      url,
      session: systemSession,
      credentials: 'omit',
      useSessionCookies: false,
      redirect: 'manual',
    })
    for (const [name, value] of Object.entries(headers)) request.setHeader(name, value)
    const cancel = () => {
      request.abort()
      reject(signal.reason)
    }
    signal.addEventListener('abort', cancel, { once: true })
    request.once('close', () => signal.removeEventListener('abort', cancel))
    request.once('redirect', (statusCode, _method, location) => {
      resolve({ statusCode, headers: { location } })
      request.abort()
    })
    request.on('error', reject)
    request.once('response', resolve)
    request.end()
  })
}

function dispose(body) {
  try {
    if (body?.destroy) body.destroy()
    else if (body?.cancel) void Promise.resolve(body.cancel()).catch(() => {})
    else if (body?.return) void Promise.resolve(body.return()).catch(() => {})
  } catch {} // A closed stream must not prevent cancellation or release of the file handle.
}

// Even an unresponsive host or proxy configuration must not stall cancellation.
function abortable(task, signal, discard) {
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason)
    if (signal.aborted) cancel()
    else signal.addEventListener('abort', cancel, { once: true })
    Promise.resolve(task).then(
      (value) => {
        signal.removeEventListener('abort', cancel)
        if (signal.aborted) discard?.(value)
        else resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', cancel)
        reject(error)
      },
    )
  })
}

function header(response, name) {
  // Node's normalized headers may hide duplicate fields. These response
  // fields must be unambiguous for both Node and Electron's array form.
  const fields = response.headersDistinct ?? response.headers
  if (!fields) return ''
  if (typeof fields.get === 'function') return fields.get(name) ?? ''
  const keys = Object.keys(fields).filter((key) => key.toLowerCase() === name)
  if (!keys.length) return ''
  const value = fields[keys[0]]
  if (keys.length !== 1 || (Array.isArray(value) && value.length !== 1) || !String(value ?? '').trim())
    throw Error('下载源返回的模型内容不匹配')
  return String(value).trim()
}

async function openModel(source, { offset = 0, proxy = false, signal, transport }) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw Error('下载源返回的文件范围不匹配')
  proxy = proxy === true
  const headers = { 'user-agent': 'ImageStride/Windows', 'accept-encoding': 'identity' }
  if (offset) headers.range = 'bytes=' + offset + '-'
  let url = endpoint(source.url)
  const request = transport ?? (proxy ? viaSystem : direct)
  for (let hops = 0; hops <= 5; hops++) {
    signal.throwIfAborted()
    const response = await abortable(request(url.href, { headers, signal, proxy }), signal, (late) =>
      dispose(late?.body ?? late),
    )
    const body = response.body ?? response
    // A reset can arrive while the store is opening its staging file.
    // The iterator below still rejects for that stream error.
    body.on?.('error', () => {})
    const status = response.statusCode ?? response.status
    if (!redirects.has(status)) return { status, body, header: (name) => header(response, name) }
    dispose(body)
    const location = header(response, 'location')
    if (!location) throw Error('模型地址缺失')
    url = endpoint(location, url)
    if (!allowed(source, url)) throw Error('模型重定向地址未授权')
  }
  throw Error('模型重定向次数过多')
}

module.exports = { openModel, dispose, endpoint, abortable }
