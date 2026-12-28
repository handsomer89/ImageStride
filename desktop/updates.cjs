const { execFile } = require('node:child_process')
const { createHash, randomUUID } = require('node:crypto')
const { lstatSync, readFileSync } = require('node:fs')
const { mkdir, mkdtemp, open, rename, rmdir, unlink } = require('node:fs/promises')
const { dirname, join } = require('node:path')
const { promisify } = require('node:util')
const { UpdateError, expect, newer, digest, verifyManifest, targets } = require('./update-manifest.cjs')
const { checkRelease, releases, openAsset } = require('./update-source.cjs')

// The archive contains the untouched portable marker. NSIS replaces it with
// its actual target directory. Never infer an installation from an .exe alone.
function packageKind(resources) {
  try {
    const marker = join(resources, 'ImageStride-edition')
    if (!lstatSync(marker).isFile()) return 'manual'
    const edition = readFileSync(marker)
      .toString('utf16le')
      .replace(/^\uFEFF/, '')
    const directory = dirname(resources)
    let installed
    try {
      installed = lstatSync(join(directory, 'Uninstall ImageStride.exe'))
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    if (!installed && edition === 'portable') return 'portable'
    if (installed?.isFile() && edition.toLowerCase() === directory.toLowerCase()) return 'setup'
  } catch {}
  return 'manual'
}

function detectKind(packaged, platform, arch, edition, resources) {
  if (!packaged) return 'manual'
  const target = targets.find((item) => item.platform === platform && item.arch === arch)
  if (!target) return 'manual'
  if (platform === 'win32') return packageKind(resources)
  return target.kinds.includes(edition) ? edition : 'manual'
}

// Node fetch doesn't set Finder's download quarantine. Use the system tool
// without a shell, never launch the DMG, and fail closed on unsupported volumes.
async function quarantine(file, create, run = promisify(execFile)) {
  const tool = '/usr/bin/xattr'
  const attribute = 'com.apple.quarantine'
  const options = { timeout: 10000, maxBuffer: 4096 }
  try {
    if (create) {
      const value = '0081;' + Math.floor(Date.now() / 1000).toString(16) + ';ImageStride;' + randomUUID()
      await run(tool, ['-s', '-w', attribute, value, file], options)
    }
    const { stdout } = await run(tool, ['-s', '-p', attribute, file], options)
    expect(/^0081;[0-9a-f]+;ImageStride;[0-9a-f-]{36}$/.test(stdout.trim()))
  } catch {
    throw new UpdateError('quarantine')
  }
}

async function transfer(request, signal, { file, version }, output, notify) {
  const hash = createHash('sha256')
  const idle = new AbortController()
  const timeout = setTimeout(() => idle.abort(), 45000)
  const active = AbortSignal.any([signal, idle.signal, AbortSignal.timeout(3600000)])
  let count = 0,
    last = 0
  try {
    const body = await openAsset(request, active, version, file)
    for await (const chunk of body) {
      active.throwIfAborted()
      timeout.refresh()
      count += chunk.length
      expect(count <= file.size, 'integrity')
      hash.update(chunk)
      await output.writeFile(chunk).catch(() => {
        throw new UpdateError('storage')
      })
      if (Date.now() - last > 120 || count === file.size) {
        last = Date.now()
        notify(count)
      }
    }
  } catch (error) {
    if (error instanceof UpdateError) throw error
    throw new UpdateError('network')
  } finally {
    clearTimeout(timeout)
  }
  expect(count === file.size && hash.digest('hex') === file.sha256, 'integrity')
}

async function saveFile(folder, release, request, signal, quarantineDmg, notify) {
  const { file } = release
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const dir = await mkdtemp(join(folder, 'ImageStride-'))
  const final = join(dir, file.name)
  const staging = final + '.part'
  let saved = false
  try {
    const output = await open(staging, 'wx', 0o600)
    try {
      await transfer(request, signal, release, output, notify)
      await output.sync()
    } finally {
      await output.close()
    }
    if (file.kind === 'dmg') await quarantineDmg(staging, true)
    signal.throwIfAborted()
    await rename(staging, final)
    saved = true
    return final
  } finally {
    if (!saved) {
      await unlink(staging).catch(() => {})
      await rmdir(dir).catch(() => {})
    }
  }
}

function updateService({
  current,
  kind,
  key,
  folder,
  shell,
  emit,
  request = fetch,
  quarantineDmg = quarantine,
  launch = (file) => require('./update-setup.cjs').startWizard(file),
  replacePortable,
}) {
  const base = { current, kind }
  let state = { ...base, phase: 'idle' }
  let release, destination, operation

  function begin() {
    const controller = new AbortController()
    const { promise, resolve } = Promise.withResolvers()
    operation = { controller, done: promise, finish: resolve }
    return controller.signal
  }
  function finish() {
    operation.finish()
    operation = undefined
  }

  function publish(changes) {
    state = { ...base, ...changes }
    emit({ ...state })
    return { ...state }
  }
  const snapshot = () => ({ ...state })
  function offer(phase, extra) {
    return publish({
      phase,
      version: release.version,
      notes: release.notes,
      verified: !!release.file,
      total: release.file?.size,
      ...extra,
    })
  }
  const failure = (error, fallback) => (error instanceof UpdateError ? error.message : fallback)
  async function check() {
    if (operation || state.phase === 'installing') return snapshot()
    const cancellation = begin()
    release = destination = undefined
    publish({ phase: 'checking' })
    try {
      const signal = AbortSignal.any([cancellation, AbortSignal.timeout(30000)])
      release = await checkRelease(request, signal, current, kind, key)
      signal.throwIfAborted()
      return release ? offer('available') : publish({ phase: 'current' })
    } catch (error) {
      release = undefined
      if (cancellation.aborted) return publish({ phase: 'idle' })
      return publish({ phase: 'error', error: failure(error, 'network') })
    } finally {
      finish()
    }
  }
  async function download() {
    if (operation || !release?.file || !['available', 'error'].includes(state.phase)) return snapshot()
    const cancellation = begin()
    offer('downloading', { received: 0 })
    try {
      destination = await saveFile(folder, release, request, cancellation, quarantineDmg, (received) =>
        offer('downloading', { received }),
      )
      return offer('ready', { received: release.file.size })
    } catch (error) {
      if (cancellation.aborted) return offer('available')
      return offer('error', { error: failure(error, 'storage') })
    } finally {
      finish()
    }
  }

  // Repeat signature, target, version and on-disk checks after the save
  // handshake, immediately before launch or revealing a download.
  async function useDownload(action) {
    if (operation || state.phase !== 'ready' || !destination) return false
    if (action === 'install' && !['setup', 'portable'].includes(kind)) return false
    if (action === 'reveal' && !['portable', 'appimage', 'dmg'].includes(kind)) return false
    begin()
    if (action === 'install') offer('installing')
    try {
      expect(newer(release.version, current))
      const manifest = verifyManifest(release.raw, release.signature, key, release.version, kind)
      const file = manifest.files.find((item) => item.kind === kind)
      const actual = await digest(destination).catch(() => {
        throw new UpdateError('integrity')
      })
      expect(actual.size === file.size && actual.sha256 === file.sha256, 'integrity')
      if (kind === 'dmg') await quarantineDmg(destination, false)
      if (action === 'reveal') shell.showItemInFolder(destination)
      else if (kind === 'setup') await launch(destination)
      else if (kind === 'portable') {
        try {
          await replacePortable(destination, file, release.version)
        } catch (error) {
          if (error instanceof UpdateError) throw error
          offer('ready', { error: 'portable', received: file.size })
          return false
        }
      }
      return true
    } catch (error) {
      offer('error', { error: failure(error, action === 'reveal' ? 'reveal' : 'launch') })
      return false
    } finally {
      finish()
    }
  }
  return {
    snapshot,
    check,
    download,
    async cancel() {
      if (operation && (state.phase === 'checking' || state.phase === 'downloading')) {
        operation.controller.abort()
        await operation.done
      }
      return snapshot()
    },
    async reveal() {
      await useDownload('reveal')
      return snapshot()
    },
    install: () => useDownload('install'),
    openReleases: () => shell.openExternal(releases),
  }
}

function createUpdater({ app, shell, emit }) {
  const { imageStrideUpdateKey, imageStrideUpdateKind } = require('../package.json')
  const kind = detectKind(app.isPackaged, process.platform, process.arch, imageStrideUpdateKind, process.resourcesPath)
  return updateService({
    current: app.getVersion(),
    kind,
    key: imageStrideUpdateKey,
    replacePortable: (archive, file, version) =>
      require('./update-portable.cjs').startPortable({
        archive,
        file,
        version,
        current: app.getVersion(),
        root: dirname(process.resourcesPath),
        temp: app.getPath('temp'),
        protectedPaths: [
          'home',
          'desktop',
          'downloads',
          'documents',
          'pictures',
          'music',
          'videos',
          'appData',
          'userData',
          'temp',
        ].map((name) => app.getPath(name)),
      }),
    folder: app.getPath(['portable', 'appimage', 'dmg'].includes(kind) ? 'downloads' : 'temp'),
    shell,
    emit,
  })
}
module.exports = { createUpdater, updateService, packageKind, detectKind, quarantine }
