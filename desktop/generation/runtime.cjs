'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { homedir } = require('node:os')
const { localPath } = require('./weights/files.cjs')

async function file(pathname) {
  try {
    return (await fs.stat(pathname)).isFile()
  } catch {
    return false
  }
}

// Limit discovery to well-known installation roots, never a recursive search
// through user folders or custom nodes. Running is a separate, explicit step.
function defaults() {
  const dirs = [path.join(homedir(), 'Documents', 'ComfyUI')]
  const drives = new Set([
    path.parse(process.cwd()).root,
    path.parse(homedir()).root,
    'D:\\',
    'C:\\',
    'E:\\',
    'F:\\',
  ])
  for (const root of drives) {
    dirs.push(
      path.join(root, 'Comfy-Desktop', 'ComfyUI-Installs', 'ComfyUI', 'ComfyUI'),
      path.join(root, 'ComfyUI_windows_portable', 'ComfyUI'),
      path.join(root, 'ComfyUI'),
    )
  }
  return dirs
}

async function inspect(root) {
  if (!(await file(path.join(root, 'comfy', 'ldm', 'qwen_image21', 'model.py')))) return
  if (!(await file(path.join(root, 'comfy_extras', 'nodes_qwen.py')))) return
  const pythonPaths = [
    path.join(root, '.venv', 'Scripts', 'python.exe'),
    path.join(root, 'venv', 'Scripts', 'python.exe'),
    path.join(root, '..', 'python_embeded', 'python.exe'),
    path.join(root, '..', 'python_embedded', 'python.exe'),
    path.join(root, '..', '.venv', 'Scripts', 'python.exe'),
  ]
  for (const py of pythonPaths) {
    if (!(await file(py))) continue
    const runtime = localPath(await fs.realpath(root))
    const python = localPath(await fs.realpath(py))
    if (path.basename(python).toLowerCase() !== 'python.exe') continue
    const manifest = await fs.readFile(path.join(runtime, 'comfyui_version.py'), 'utf8').catch(() => '')
    const version = manifest.match(/__version__\s*=\s*["']([0-9.]{2,25})["']/)?.[1]
    return { root: runtime, python, version }
  }
}

async function findRuntime(selected) {
  let dirs
  if (selected) {
    const base = localPath(selected)
    dirs = [
      base,
      path.join(base, 'ComfyUI'),
      path.join(base, 'ComfyUI', 'ComfyUI'),
      path.join(base, 'ComfyUI-Installs', 'ComfyUI', 'ComfyUI'),
    ]
  } else dirs = defaults()
  for (const folder of dirs) {
    const runtime = await inspect(folder).catch(() => undefined)
    if (runtime) return runtime
  }
}

module.exports = { findRuntime }
