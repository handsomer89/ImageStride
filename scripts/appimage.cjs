'use strict'

// Use the pinned builder toolset (including its digest checks), but keep
// Chromium's sandbox on even on hosts that restrict user namespaces.
const path = require('node:path')
const fs = require('node:fs/promises')
const { execFileSync } = require('node:child_process')
const { Arch } = require('builder-util')
const { getAppImageTools } = require('app-builder-lib/out/toolsets/linux')
const { version } = require('../package.json')

async function build() {
  if (process.platform !== 'linux' || process.arch !== 'x64') throw Error('Requires Linux x64')
  const dir = path.resolve(__dirname, '..', 'release', version)
  const name = 'ImageStride-' + version + '-linux-x64.AppImage'
  const stage = await fs.mkdtemp(path.join(dir, '.appimage-'))
  const root = path.join(stage, 'root')
  const out = path.join(stage, name)
  try {
    const { runtime, desktopFileValidate, mksquashfs } = await getAppImageTools('1.0.3', Arch.x64)
    await fs.cp(path.join(dir, 'linux-unpacked'), root, { recursive: true, verbatimSymlinks: true })
    await fs.copyFile(path.join(root, 'resources/icon.png'), path.join(root, 'imagestride.png'))
    await fs.symlink('imagestride.png', path.join(root, '.DirIcon'))
    await fs.writeFile(path.join(root, 'AppRun'), `#!/bin/sh
set -eu
APPDIR="$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)"
exec "$APPDIR/imagestride" "$@"
`, { mode: 0o755 })
    await fs.writeFile(path.join(root, 'imagestride.desktop'), `[Desktop Entry]
Type=Application
Name=ImageStride
Exec=imagestride %F
Icon=imagestride
Terminal=false
Categories=Graphics;Photography;
MimeType=image/jpeg;image/png;image/webp;image/x-adobe-dng;
`)
    execFileSync(desktopFileValidate, [path.join(root, 'imagestride.desktop')])
    // The squashfs is root-owned. Never carry a private build umask or
    // setuid bits into the image. Leave symlink targets untouched.
    await fs.chmod(root, 0o755)
    for (const entry of await fs.readdir(root, {recursive: true, withFileTypes: true})) {
      const file = path.join(entry.parentPath, entry.name)
      if (entry.isSymbolicLink()) continue
      await fs.chmod(file, entry.isDirectory() || (await fs.stat(file)).mode & 0o111 ? 0o755 : 0o644)
    }
    const prefix = await fs.readFile(runtime)
    execFileSync(mksquashfs, [root, out, '-offset', String(prefix.length), '-all-root', '-noappend',
      '-no-progress', '-no-xattrs', '-no-fragments', '-processors', '4'], { stdio: 'inherit' })
    const file = await fs.open(out, 'r+')
    try {
      await file.writeFile(prefix)
      await file.chmod(0o755)
    } finally { await file.close() }
    await fs.rename(out, path.join(dir, name))
  } finally { await fs.rm(stage, { recursive: true, force: true }) }
}
build().catch((error) => { console.error(error); process.exitCode = 1 })
