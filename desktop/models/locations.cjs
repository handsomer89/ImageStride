'use strict'

const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { randomUUID } = require('node:crypto')
const { manifest: models } = require('./manifest.cjs')
const { manifest: diffusion } = require('../generation/catalog.cjs')
const { localPath, inside, directoryAt, inspectFile, findLibrary, token } = require('../generation/weights/files.cjs')
const catalogs = { models, diffusion }
const kinds = Object.keys(catalogs)
const unsafe = '请为两类模型选择独立的本地文件夹，避开根目录、链接、应用和其他数据目录'
const changed = '文件或目录已变化，请重新选择'
const conflict = '目标位置有同名文件，已保留原文件，请检查后重试'
const denied = '仅可移除或替换由 ImageStride 管理的文件'
const inaccessible = '模型目录不可用，请检查磁盘和读写权限'
const noSpace = '磁盘空间不足，请清理后继续'
const same = (a, b) => !path.relative(a, b)
const overlap = (a, b) => inside(a, b) || inside(b, a)
// Legacy links can refer to ComfyUI itself or its models directory.
const absorbs = (root, linked, key) => !!linked && (same(root, linked) ||
  same(path.join(root, 'models'), linked) || (key === 'external' && same(root, path.join(linked, 'models'))))
const identity = (stamp) => stamp.split('/').slice(0, 3).join('/')
const bigint = { bigint: true }

function read(file) {
  let info
  try {
    info = fs.lstatSync(file)
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw error
  }
  if (!info.isFile() || info.nlink !== 1 || info.size > 1024 * 1024) throw Error(changed)
  return fs.readFileSync(file)
}

// The two stores can finish downloads concurrently. Serialize the small
// receipt + path update in one main-process turn, never across an await.
function write(file, value) {
  const temp = file + '.' + randomUUID()
  try {
    fs.writeFileSync(temp, value, { flag: 'wx', mode: 0o600, flush: true })
    fs.renameSync(temp, file)
    if (process.platform !== 'win32') {
      try {
        const dir = fs.openSync(path.dirname(file), 'r')
        try { fs.fsyncSync(dir) } finally { fs.closeSync(dir) }
      } catch {} // Some filesystems do not support syncing directories.
    }
  } catch (error) {
    try { fs.unlinkSync(temp) } catch {}
    throw error
  }
}

function generationPrefs(profile) {
  const data = read(path.join(profile, 'generation.json'))
  try {
    const prefs = JSON.parse(data || '{}')
    if (prefs && typeof prefs === 'object') return prefs
  } catch {} // A broken optional setting must not disable the managed stores.
  return {}
}

function externalFolders(profile, target, pending) {
  const prefs = generationPrefs(profile)
  if (pending !== undefined) prefs.external = pending
  return ['external', 'int4Folder'].filter(key => prefs[key] && !(target && (absorbs(target, prefs[key], key) ||
    (key === 'int4Folder' && inside(target, prefs[key])))))
    .map(key => localPath(prefs[key]))
}

function validate(dir, kind, { profile, install, paths, external = [] }) {
  if (!kinds.includes(kind)) throw Error(unsafe)
  const root = localPath(dir)
  const other = kind === 'models' ? 'diffusion' : 'models'
  const home = os.homedir()
  if (
    same(root, path.parse(root).root) || same(root, home) || dir.startsWith('//') ||
    ['Desktop', 'Pictures', 'Documents', 'Downloads', 'Music', 'Videos'].some((name) => same(root, path.join(home, name))) ||
    (process.platform === 'win32' && root.slice(3).split(/[\\/]/).some((component) =>
      /[. ]$|[<>"|?*]|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(component))) ||
    (overlap(root, profile) && !same(root, path.join(profile, kind))) ||
    (install && overlap(root, install)) ||
    overlap(root, paths[other]) || external.some((item) => overlap(root, item))
  ) throw Error(unsafe)
  return root
}

// Check the nearest existing ancestor before creating anything. A recursive
// mkdir through a junction could otherwise create folders outside the target.
async function prepare(dir) {
  let parent = dir
  while (!(await directoryAt(parent))) {
    const next = path.dirname(parent)
    if (next === parent) throw Error(unsafe)
    parent = next
  }
  await fs.promises.mkdir(dir, { recursive: true })
  const id = await directoryAt(dir)
  if (!id) throw Error(unsafe)
  const probe = path.join(dir, '.imagestride-' + randomUUID())
  const out = await fs.promises.open(probe, 'wx', 0o600)
  let stamp
  try {
    stamp = token(await out.stat(bigint))
  } finally {
    await out.close()
  }
  if ((await inspectFile(probe, true))?.stamp !== stamp) throw Error(changed)
  await fs.promises.unlink(probe)
  return id
}

function registry(profile, install, fallback = false, layout = { root: profile, cache: profile }) {
  const reserved = layout.root === profile ? [] : [layout.cache, path.join(layout.root, 'engines')]
  const defaults = { models: path.join(profile, 'models'), diffusion: path.join(profile, 'diffusion') }
  const file = path.join(profile, 'model-locations.json')
  const initial = { version: 1, paths: defaults, owned: [] }
  let stored, pending, data = initial, damaged = false
  try {
    stored = read(file)
    if (stored) data = JSON.parse(stored.toString())
    if (data?.version !== 1 || !Array.isArray(data.owned) ||
        data.owned.some((item) => !kinds.includes(item.kind) || localPath(item.dir) !== item.dir) ||
        (data.publishing && !Array.isArray(data.publishing))) throw Error(changed)
    for (const kind of kinds) validate(data.paths[kind], kind, { profile, install, paths: data.paths })
  } catch (error) {
    // A damaged optional preference must not lock the user out of editing.
    // Uninstall always uses strict mode and never falls back to other paths.
    if (!fallback) throw error
    data = initial
    damaged = true
  }
  function save(patch) {
    const next = { ...data, ...patch }
    const changedFolder = patch.paths && !same(data.paths.diffusion, patch.paths.diffusion)
    if (changedFolder && !patch.diffusionFallback) delete next.diffusionFallback
    if (read(file)?.toString() !== last) throw Error(changed)
    if (damaged) {
      if (!stored || !patch.paths) throw Error(changed)
      fs.writeFileSync(file + '.' + randomUUID() + '.bak', stored, { flag: 'wx', mode: 0o600 })
      damaged = false
    }
    const text = JSON.stringify(next)
    write(file, text)
    data = next
    if (changedFolder) pending = null
    last = text
  }
  let last = stored?.toString()
  function add(owned, kind, dir, name, stamp) {
    const records = owned.filter((x) => !same(x.dir, dir) || x.file !== name)
    return [...records, { dir, kind, file: name, identity: identity(stamp) }]
  }
  function policy(kind, dir = data.paths[kind]) {
    const custom = !same(defaults[kind], dir)
    const recorded = entry => data.owned.some(row => row.kind === kind && same(dir, row.dir) &&
      row.file === path.basename(entry.path) && row.identity === identity(entry.stamp))
    // Default private stores predate receipts. Other folders are shared.
    const owns = entry => !custom || recorded(entry)
    const without = (name) => data.owned.filter((item) => !same(item.dir, dir) || item.file !== name)
    const pending = (name) => (data.publishing ?? []).filter((p) => p.kind !== kind || p.name !== name)
    return {
      custom, owns,
      // A crash between link() and unlink() otherwise leaves two hard links
      // that the storage guard correctly refuses to open as writable files.
      reserve(file, staged, info) {
        const name = path.basename(file)
        const ticket = { kind, name, part: path.basename(staged), id: identity(token(info)) }
        save({ publishing: [...pending(name), ticket] })
      },
      complete(file, info) {
        const name = path.basename(file)
        const part = '.' + name + '.part'
        const downloaded = data.publishing?.some((p) => p.kind === kind && p.name === name && p.part === part)
        const owned = downloaded ? without(part) : data.owned
        save({
          publishing: pending(name),
          owned: custom ? add(owned, kind, dir, name, token(info)) : owned,
        })
      },
      record(file, info) {
        if (!recorded({ path: file, stamp: token(info) }))
          save({ owned: add(data.owned, kind, dir, path.basename(file), token(info)) })
      },
      forget(file) {
        const owned = without(path.basename(file))
        if (owned.length !== data.owned.length) save({ owned })
      },
    }
  }
  function target(kind, dir, paths = data.paths) {
    const external = [...reserved, ...externalFolders(profile, kind === 'diffusion' && dir, pending)]
    const root = validate(dir, kind, { profile, install, paths, external })
    if (data.owned.some((item) => overlap(item.dir, root) && (kind !== item.kind || !same(item.dir, root))))
      throw Error(unsafe)
    if (!same(root, paths[kind]) && overlap(root, paths[kind])) throw Error(unsafe)
    return root
  }
  // The old picker stored ComfyUI separately. Adopt it once, before the
  // first settings read. A saved choice (including the default) wins.
  async function upgrade() {
    pending = null
    if (damaged || data.migration || data.publishing?.length || !same(data.paths.diffusion, defaults.diffusion)) return
    try {
      let legacy = data.diffusionFallback
      if (!last) {
        const prefs = generationPrefs(profile)
        if (!prefs?.runtime) legacy = prefs?.external
      }
      if (!legacy || same(legacy, defaults.diffusion)) return
      pending = target('diffusion', legacy)
      const dir = await findLibrary(pending, catalogs.diffusion)
      if (dir && await fs.promises.access(dir, fs.constants.W_OK).then(() => true, () => false)) {
        const diffusion = target('diffusion', dir)
        save({ paths: { ...data.paths, diffusion }, diffusionFallback: defaults.diffusion })
      } else if (!data.diffusionFallback) {
        // Retry adoption on next launch, even if generation.json is rewritten.
        save({ diffusionFallback: pending })
      }
    } catch {} // Never interrupt startup for an unavailable old preference.
  }
  return {
    profile, install, layout, policy, target, save, add, upgrade,
    get fallback() {
      if (same(data.paths.diffusion, defaults.diffusion)) return pending ?? undefined
      if (data.diffusionFallback === defaults.diffusion) return defaults.diffusion
    },
    get data() { return data },
    get paths() { return { ...data.paths } },
    get fresh() { return !last && !damaged },
    get damaged() { return damaged },
    checkLibrary(dir) {
      if ([...reserved, install, data.paths.models, ...data.owned.map((item) => item.dir)]
        .some((p) => p && !same(p, data.paths.diffusion) && overlap(p, dir)) || inside(dir, data.paths.diffusion))
        throw Error(unsafe)
    },
  }
}

// Installer intent applies only to the original Windows account on a new
// profile. It is never a download instruction and cannot override upgrades.
async function applyInstaller(store, resources) {
  const { profile } = store
  if (!resources || !store.fresh || ['library.sqlite3', 'model-selection-seen.txt', 'generation.json', 'models', 'diffusion']
    .some((file) => fs.existsSync(path.join(profile, file)))) return
  const marker = read(path.join(resources, 'model-locations.ini'))
  const match = marker && /^\uFEFF\[models\]\r?\nprofile=([^\r\n]+)\r?\nmodels=([^\r\n]*)\r?\ndiffusion=([^\r\n]*)\r?\n?$/.exec(marker.toString('utf16le'))
  const { root } = store.layout
  const request = match && same(localPath(match[1]), profile) ? match : []
  if (!request.length && root === profile) return
  const paths = store.paths
  for (const [i, kind] of kinds.entries()) {
    paths[kind] = store.target(kind, request[i + 2] || path.join(root, kind), paths)
  }
  for (const [i, kind] of kinds.entries()) {
    try {
      await prepare(paths[kind])
    } catch (error) {
      if (request[i + 2]) throw error
      // One unavailable default must not reset the other model location.
      paths[kind] = store.paths[kind]
    }
  }
  store.save({ paths })
}

// Probe the fixed private catalogue and actual receipts only. A partial
// download has no complete digest, so it always needs its creation receipt.
async function ownedWeights(profile, install) {
  const store = registry(profile, install)
  const external = externalFolders(profile, store.paths.diffusion)
  const candidates = []
  for (const kind of kinds) {
    const catalog = new Map(catalogs[kind].map(row => [row.file, row]))
    const home = path.join(profile, kind)
    const files = [...catalog.keys()].map(file => ({ dir: home, file }))
    for (const item of store.data.owned) {
      if (item.kind === kind && (!same(item.dir, home) || item.file.endsWith('.part'))) files.push(item)
    }
    for (const { dir, file, identity: id } of files) {
      const partial = file.startsWith('.') && file.endsWith('.part')
      const row = catalog.get(partial ? file.slice(1, -5) : file)
      if (!row) continue
      try {
        validate(dir, kind, { profile, install, paths: store.paths, external })
        const entry = await inspectFile(path.join(dir, file), true)
        if (!entry || ((partial || !same(dir, home)) && identity(entry.stamp) !== id)) continue
        if (partial ? entry.bytes <= row.bytes : entry.bytes === row.bytes)
          candidates.push({ ...entry, dir, kind, file, partial, sha256: row.sha256 })
      } catch {} // Leave offline, changed or redirected files alone.
    }
  }
  return candidates
}

module.exports = {
  registry, applyInstaller, ownedWeights, prepare, catalogs, kinds, same, identity, absorbs,
  unsafe, changed, conflict, denied, inaccessible, noSpace,
}
