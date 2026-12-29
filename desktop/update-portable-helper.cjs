// Copied out of the running, trusted app before the swap. This file must
// stay self-contained: the detached Node-mode process cannot require app.asar.
const { createHash } = require('node:crypto')
const { spawn } = require('node:child_process')
const { basename, dirname, join, relative, resolve } = require('node:path')
const { setTimeout: pause } = require('node:timers/promises')
// A packaged Electron app otherwise sees the app.asar file as a directory.
// Electron also virtualizes ASAR paths in ELECTRON_RUN_AS_NODE child processes.
const disk = process.versions.electron ? require('original-fs') : require('node:fs')
const { lstat, readFile, readdir, realpath, rename, writeFile } = disk.promises

const inventory = 'resources/ImageStride-inventory.json'
const executable = 'ImageStride.exe'

function ensure(ok) {
  if (!ok) throw Error('Unsafe portable update')
}
function validName(name) {
  ensure(name && name.length <= 255 && !/[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(name))
  const base = name.split('.')[0].trimEnd()
  ensure(!/^(?:con|conin\$|conout\$|clock\$|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i.test(base))
}
async function directory(path) {
  ensure(resolve(path) === path && (await lstat(path)).isDirectory())
  ensure(!relative(await realpath(path), path))
}

async function sha256(file) {
  const hash = createHash('sha256')
  for await (const chunk of disk.createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

// Include empty directories and every file except the inventory itself.
// Never accept a link, an installation, or an unlisted user file as portable.
async function describe(root, version, known) {
  await directory(root)
  const files = Object.create(null)
  const folders = []
  async function walk(prefix) {
    for (const name of (await readdir(join(root, prefix))).sort()) {
      validName(name)
      const path = prefix + name
      const absolute = join(root, path)
      const entry = await lstat(absolute)
      if (entry.isDirectory()) {
        if (known) ensure(known.folders.includes(path))
        folders.push(path)
        await walk(path + '/')
      } else {
        ensure(entry.isFile() && entry.nlink === 1)
        if (path !== inventory) {
          if (known) ensure(Object.hasOwn(known.files, path) && known.files[path][0] === entry.size)
          files[path] = [entry.size, await sha256(absolute)]
        }
      }
    }
  }
  await walk('')
  ensure(files[executable] && files['resources/app.asar'] && files['resources/ImageStride-edition'])
  ensure(!files['Uninstall ImageStride.exe'])
  ensure((await readFile(join(root, 'resources/ImageStride-edition'), 'utf16le')) === 'portable')
  return JSON.stringify({ format: 'ImageStridePortable/1', version, folders, files })
}

async function verifiedInventory(root, expected) {
  const path = join(root, inventory)
  const info = await lstat(path)
  ensure(info.isFile() && info.size < 4 * 1024 * 1024)
  const text = await readFile(path, 'utf8')
  const hash = createHash('sha256').update(text).digest('hex')
  if (expected) ensure(hash === expected)
  return { text, hash, layout: JSON.parse(text) }
}
async function verify(root, version, expected) {
  const { text, hash, layout } = await verifiedInventory(root, expected)
  ensure((await describe(root, version, layout)) === text)
  return hash
}

function start(root, args = []) {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  return new Promise((resolve, reject) => {
    const child = spawn(join(root, executable), args, { cwd: root, env, detached: true, stdio: 'ignore' })
    child.once('error', reject)
    child.once('spawn', () => {
      // An immediate loader failure should restore the old directory.
      const timer = setTimeout(() => {
        child.unref()
        resolve()
      }, 4000)
      child.once('exit', (code) => {
        clearTimeout(timer)
        if (code === 0) resolve()
        else reject(Error('Portable restart failed'))
      })
    })
  })
}

// v1.1.0's updater accepts only the original flat, signed archive. Nest
// that verified directory once after the running executable exits. All
// subsequent swaps operate on the app slot alone.
async function nest({ root, work, current, oldHash, files }, restart = start) {
  ensure(dirname(root) === dirname(work) && basename(work).startsWith('ImageStride-layout-'))
  await directory(work)
  ensure(!(await readdir(work)).length)
  await verify(root, current, oldHash)
  const program = join(root, 'app')
  const previous = join(work, 'previous')
  await rename(root, previous)
  let moved = false
  let created = false
  try {
    await disk.promises.mkdir(root)
    created = true
    await rename(previous, program)
    moved = true
    await restart(program, files)
  } catch (error) {
    if (moved) await rename(program, previous)
    if (created) await disk.promises.rmdir(root).catch(async error => {
      if (!['ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error
      await rename(root, join(work, 'failed-start'))
    })
    await rename(previous, root)
    throw error
  }
  await disk.promises.rmdir(work).catch(() => {})
}

// Both destinations are reserved inside a newly created sibling directory.
// Never merge directories and never remove the backup, even on restart failure.
async function swap(plan, restart = start) {
  const { root, work, current, version, oldHash, nextHash } = plan
  ensure(dirname(root) === dirname(work) && basename(work).startsWith('ImageStride-backup-'))
  await directory(work)
  const next = join(work, 'next')
  const previous = join(work, 'previous')
  ensure((await readdir(work)).join() === 'next')
  await verify(next, version, nextHash)
  await verify(root, current, oldHash)
  await rename(root, previous)
  let moved = false
  try {
    await rename(next, root)
    moved = true
    // Check again at the final path, after both directory renames.
    await verify(root, version, nextHash)
    await restart(root)
  } catch (error) {
    if (moved) await rename(root, next)
    await rename(previous, root)
    throw error
  }
}

async function waitForExit(pid) {
  ensure(Number.isInteger(pid) && pid > 0 && pid !== process.pid)
  for (let attempt = 0; attempt < 600; attempt++) {
    try {
      process.kill(pid, 0) // Existence check only. Never terminate an editor.
    } catch (error) {
      if (error.code === 'ESRCH') return
      throw error
    }
    await pause(200)
  }
  throw Error('Editor is still running')
}

async function main() {
  const plan = JSON.parse(Buffer.from(process.argv[2], 'base64').toString('utf8'))
  // A failed hand-off, timeout or parent crash before GO does nothing.
  process.stdout.write('READY\n')
  let command = ''
  for await (const bytes of process.stdin) command += bytes
  if (command !== 'GO\n') return
  let exited = false
  try {
    await waitForExit(plan.pid)
    exited = true
    if (plan.nest) await nest(plan)
    else await swap(plan)
  } catch {
    const note =
      '更新未完成。请保留此文件夹并检查原程序目录和 previous 备份。\r\n' +
      'Update incomplete. Keep this folder and check the app directory and previous backup.\r\n'
    await writeFile(join(plan.work, 'UPDATE-FAILED.txt'), note, { flag: 'wx' }).catch(() => {})
    // Start only a verified restored program. Leave all other files intact.
    if (!exited) return
    await verify(plan.root, plan.current, plan.oldHash)
    await start(plan.root, plan.nest ? ['--keep-flat', ...plan.files] : [])
  }
}

if (require.main === module)
  main().catch(() => {
    process.exitCode = 1
  })
module.exports = {
  disk,
  inventory,
  describe,
  verify,
  verifiedInventory,
  sha256,
  validName,
  ensure,
  swap,
  nest,
  waitForExit,
}
