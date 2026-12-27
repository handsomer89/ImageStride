// Opt-in provisioning for local tests. This never changes the installed user's library.
const { join, resolve, relative } = require('node:path')
const { mkdir, realpath } = require('node:fs/promises')
const { manifest, resolveIds } = require('../desktop/models/manifest.cjs')
const { createModelStore } = require('../desktop/models/store.cjs')
async function main() {
  const root = resolve(__dirname, '..')
  const path = join(root, '.local', 'models')
  await mkdir(path, { recursive: true })
  if (relative(await realpath(root), await realpath(path)) !== join('.local', 'models'))
    throw Error('模型目录不能重定向')
  const args = process.argv.slice(2)
  if (!args.length) {
    console.log('按需准备离线测试模型，直连下载至 .local/models')
    for (const m of manifest) console.log(m.id, m.name, (m.bytes / 1048576).toFixed(1) + ' MiB')
    console.log('npm run models -- face pose-lite')
    return
  }
  const ids = resolveIds(args.length === 1 && args[0] === 'all' ? manifest.map((m) => m.id) : args)
  const progress = new Map()
  const store = createModelStore({
    dir: path,
    manifest,
    onEvent(e) {
      const percent = Math.floor((e.received / e.total) * 10) * 10
      const key = [e.state, e.source, percent].join()
      if (progress.get(e.id) === key) return
      progress.set(e.id, key)
      console.log(e.id, e.state, e.source ?? '', percent + '%', e.error ?? '')
    },
  })
  process.once('SIGINT', () => store.close())
  try {
    await store.install(ids, { allowProxy: false })
    for (const id of ids) await store.path(id)
    console.log('已校验', ids.join(', '))
  } finally {
    store.close()
  }
}
main().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
