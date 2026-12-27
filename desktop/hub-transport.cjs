const { lookup } = require('node:dns')
const { request } = require('node:https')
const { BlockList, isIP } = require('node:net')

// Custom repositories and optional score services use a credential-free direct
// connection. Resolve once for each connection and give TLS only public addresses.
// Keep the original hostname for certificate verification. Never follow redirects.
const privateRanges = new BlockList()
for (const [ip, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
])
  privateRanges.addSubnet(ip, bits, 'ipv4')
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')
for (const [ip, bits] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
])
  privateRanges.addSubnet(ip, bits, 'ipv6')

function isPublic(address) {
  const family = isIP(address)
  if (family === 4) return !privateRanges.check(address, 'ipv4')
  return family === 6 && globalV6.check(address, 'ipv6') && !privateRanges.check(address, 'ipv6')
}
function publicLookup(name, options, callback) {
  lookup(name, { all: true, family: options.family || 0 }, (error, addresses) => {
    if (error) return callback(error)
    const valid = addresses.filter((it) => isPublic(it.address))
    if (!valid.length) return callback(Error('共享服务地址不可用。'))
    if (options.all) callback(null, valid)
    else callback(null, valid[0].address, valid[0].family)
  })
}
// The desktop constructs these parameters. A custom endpoint may have a
// directory prefix but cannot add query fields or forward the bearer token.
function pagedStats(endpoint) {
  if (!/\/v2\/(?:preset|workflow)$/.test(endpoint.pathname)) return false
  const query = endpoint.search
  if (query.startsWith('?items=')) {
    const keys = query.slice(7).split(',')
    return keys.length <= 24 && keys.every((key) => /^[a-z][a-z0-9-]{0,47}\.[1-9][0-9]{0,5}$/.test(key))
  }
  return /^\?order=(?:downloads|likes|rating)&catalog=[a-f0-9]{64}&brief=1(?:&after=[0-9_.-]{3,35})?(?:&include=[a-f0-9]{1,2500})?$/.test(
    query,
  )
}

async function requestPublic(url, { limit, token, body, timeout = 15000 }) {
  const endpoint = new URL(url)
  if (
    endpoint.protocol !== 'https:' ||
    endpoint.password ||
    endpoint.username ||
    (endpoint.search && !(token && body === undefined && pagedStats(endpoint))) ||
    endpoint.hash ||
    isIP(endpoint.hostname.replace(/^\[|\]$/g, ''))
  )
    throw Error('共享服务仅支持公共 HTTPS 域名。')
  const headers = { Accept: token ? 'application/json' : '*/*', 'User-Agent': 'ImageStride Hub' }
  if (token) headers.Authorization = 'Bearer ' + token
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    headers['Content-Length'] = Buffer.byteLength(body)
  }
  return new Promise((resolve, reject) => {
    const req = request(
      endpoint,
      {
        method: body === undefined ? 'GET' : 'POST',
        agent: false,
        headers,
        signal: AbortSignal.timeout(timeout),
        lookup: publicLookup,
      },
      (res) => {
        res.once('error', reject)
        if (res.statusCode !== 200 || Number(res.headers['content-length']) > limit) {
          const error = Error('共享服务未返回可用内容。')
          if (res.statusCode === 404) error.code = 'HUB_NOT_FOUND'
          reject(error)
          res.destroy()
          return
        }
        let total = 0
        const chunks = []
        res.on('data', (chunk) => {
          total += chunk.length
          if (total > limit) {
            reject(Error('共享文件过大。'))
            res.destroy()
          } else chunks.push(chunk)
        })
        res.once('end', () =>
          res.complete ? resolve(Buffer.concat(chunks, total)) : reject(Error('共享内容不完整。')),
        )
      },
    )
    req.once('error', reject)
    req.end(body)
  })
}
module.exports = { requestPublic, isPublic, pagedStats }
