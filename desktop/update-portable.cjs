const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const { readFile } = require('node:fs/promises')
const { dirname, isAbsolute, join, relative, sep } = require('node:path')
const { Unzip, UnzipInflate } = require('fflate')
const { expect, newer } = require('./update-manifest.cjs')
const {
  disk,
  inventory,
  verify,
  verifiedInventory,
  ensure,
  validName,
  sha256,
} = require('./update-portable-helper.cjs')
const { mkdir, mkdtemp, copyFile, rm, writeFile } = disk.promises

function contains(parent, child) {
  const path = relative(parent, child)
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path)
}

// Stream entries into a newly created sibling. Never honor archive permissions,
// symlinks or absolute paths. Every output is a directory or an exclusive file.
// Re-hash the exact compressed bytes consumed here before trusting any output.
async function extract(archive, expected, next) {
  await mkdir(next, { mode: 0o700 })
  const seen = new Set()
  const hash = createHash('sha256')
  const inventoryHash = createHash('sha256')
  let fd,
    total = 0,
    compressed = 0
  const unzip = new Unzip((entry) => {
    const folder = entry.name.endsWith('/')
    const name = folder ? entry.name.slice(0, -1) : entry.name
    ensure(fd === undefined && seen.size < 20000 && !seen.has(name.toLowerCase()))
    seen.add(name.toLowerCase())
    ensure(Number.isSafeInteger(entry.originalSize) && entry.originalSize >= 0)
    total += entry.originalSize
    ensure(total <= 4 * 1024 ** 3)
    const segments = name.split('/')
    segments.forEach(validName)
    const file = join(next, ...segments)
    ensure(contains(next, file))
    let dir = next
    for (const segment of folder ? segments : segments.slice(0, -1)) {
      dir = join(dir, segment)
      if (!disk.existsSync(dir)) disk.mkdirSync(dir)
      ensure(disk.lstatSync(dir).isDirectory())
    }
    if (folder) {
      ensure(entry.originalSize === 0 && entry.size === 0)
      return
    }
    fd = disk.openSync(file, 'wx')
    let count = 0
    entry.ondata = (error, data, final) => {
      if (error) throw error
      count += data.length
      ensure(count <= entry.originalSize)
      if (name === inventory) inventoryHash.update(data)
      if (data.length) ensure(disk.writeSync(fd, data) === data.length)
      if (final) {
        ensure(count === entry.originalSize)
        disk.closeSync(fd)
        fd = undefined
      }
    }
    entry.start()
  })
  unzip.register(UnzipInflate)
  try {
    for await (const chunk of disk.createReadStream(archive, { highWaterMark: 32768 })) {
      compressed += chunk.length
      expect(compressed <= expected.size, 'integrity')
      hash.update(chunk)
      unzip.push(chunk)
    }
    unzip.push(new Uint8Array(), true)
    ensure(fd === undefined)
    expect(compressed === expected.size && hash.digest('hex') === expected.sha256, 'integrity')
    // Trust only the inventory bytes extracted from the signed archive.
    // A replaced on-disk inventory cannot authorize a modified runtime.
    return inventoryHash.digest('hex')
  } finally {
    if (fd !== undefined) disk.closeSync(fd)
  }
}

async function preparePortable({ root, archive, file, current, version, protectedPaths }) {
  ensure(newer(version, current) && dirname(root) !== root && !root.startsWith('\\\\'))
  ensure(![...protectedPaths, archive].some((path) => contains(root, path)))
  const oldHash = await verify(root, current)
  const work = await mkdtemp(join(dirname(root), 'ImageStride-backup-'))
  try {
    const next = join(work, 'next')
    const nextHash = await extract(archive, file, next)
    await verify(next, version, nextHash)
    // Do not rely on a file list supplied solely by the existing directory.
    // A package that retires paths needs a manual migration.
    const old = (await verifiedInventory(root, oldHash)).layout
    const allowed = (await verifiedInventory(next, nextHash)).layout
    ensure(Object.keys(old.files).every((name) => Object.hasOwn(allowed.files, name)))
    ensure(old.folders.every((name) => allowed.folders.includes(name)))
    return { root, work, current, version, oldHash, nextHash, pid: process.pid }
  } catch (error) {
    // Only this fresh extraction directory can be discarded. After hand-off
    // it may contain the original program and must never be auto-removed.
    await rm(work, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

// The helper runs out of a separate temporary directory. Neither the old
// program nor its replacement may be locked by the process doing the swap.
async function helperRuntime(plan, temp) {
  const dir = await mkdtemp(join(temp, 'ImageStride-helper-'))
  const source = plan.nest ? plan.root : join(plan.work, 'next')
  const { layout } = await verifiedInventory(source, plan.nextHash)
  for (const [name, [, digest]] of Object.entries(layout.files)) {
    if (name.includes('/') || !/^(ImageStride\.exe|.*\.(?:dll|dat|bin|pak))$/i.test(name)) continue
    const to = join(dir, name)
    await copyFile(join(source, name), to, disk.constants.COPYFILE_EXCL)
    ensure((await sha256(to)) === digest)
  }
  // This script comes from the running app.asar, not an external helper URL.
  const code = await readFile(join(__dirname, 'update-portable-helper.cjs'))
  const helper = join(dir, 'update.cjs')
  await writeFile(helper, code, { flag: 'wx' })
  ensure((await sha256(helper)) === createHash('sha256').update(code).digest('hex'))
  return dir
}

async function handOff(plan, dir, runtime = join(dir, 'ImageStride.exe')) {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  delete env.NODE_OPTIONS
  delete env.NODE_PATH
  const args = [join(dir, 'update.cjs'), Buffer.from(JSON.stringify(plan)).toString('base64')]
  const child = spawn(runtime, args, {
    env,
    cwd: dir,
    detached: true,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  let timeout
  await new Promise((resolve, reject) => {
    const failed = () => reject(Error('Portable hand-off failed'))
    timeout = setTimeout(failed, 15000)
    child.once('error', failed)
    child.once('exit', failed)
    child.stdin.on('error', failed)
    child.stdout.on('error', failed)
    child.stdout.once('data', (bytes) => {
      if (bytes.toString() !== 'READY\n') return failed()
      child.stdin.end('GO\n', (error) => (error ? failed() : resolve()))
    })
  }).finally(() => {
    clearTimeout(timeout)
    child.stdin.destroy()
    child.stdout.destroy()
    child.unref()
  })
  return child.pid
}

async function organizePortable(app, files) {
  // The layout helper relaunches with document paths only. An explicitly
  // isolated instance must never restart against the default user profile.
  if (app.commandLine.hasSwitch('user-data-dir')) return false
  const root = dirname(process.resourcesPath)
  if (process.argv.includes('--keep-flat') || require('node:path').basename(root).toLowerCase() === 'app' ||
      !disk.existsSync(join(root, inventory)) || require('./updates.cjs').packageKind(process.resourcesPath) !== 'portable')
    return false
  const temp = app.getPath('temp')
  if (['home', 'desktop', 'downloads', 'documents', 'pictures', 'music', 'videos', 'appData', 'userData', 'temp']
    .some(name => contains(root, app.getPath(name)))) return false
  const current = app.getVersion()
  const oldHash = await verify(root, current)
  const work = await mkdtemp(join(dirname(root), 'ImageStride-layout-'))
  const plan = { root, work, current, oldHash, nextHash: oldHash, files, nest: true, pid: process.pid }
  try {
    const dir = await helperRuntime(plan, temp)
    await handOff(plan, dir)
    return true
  } catch (e) {
    await disk.promises.rmdir(work).catch(() => {})
    throw e
  }
}

async function startPortable(options) {
  const plan = await preparePortable(options)
  const dir = await helperRuntime(plan, options.temp)
  await handOff(plan, dir)
}

module.exports = { organizePortable, startPortable, preparePortable, handOff }
