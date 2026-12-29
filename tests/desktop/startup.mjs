// Exercise the real startup/exit race without opening a native error dialog on failure.
import { editorArgs } from './accept-agreement.mjs'
import { _electron } from '@playwright/test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const local = join(root, '.local')
await mkdir(local, { recursive: true })
assert.equal(relative(await realpath(root), await realpath(local)), '.local')
const executablePath = process.argv[2] && process.argv[2] !== '-' ? resolve(process.argv[2]) : undefined
const profile = await mkdtemp(join(local, 'fast-close-'))
const instance = await _electron.launch({
  cwd: root,
  executablePath,
  args: editorArgs(profile, executablePath),
})
const child = instance.process()
const exited = new Promise((resolve) => child.once('exit', resolve))
const loading = await instance.evaluate(({ dialog, app, BrowserWindow }) => {
  dialog.showErrorBox = () => app.exit(77)
  return BrowserWindow.getAllWindows()[0]?.webContents.isLoadingMainFrame()
})
await instance.close()
assert.equal(await exited, 0, '快速关闭不应触发启动错误')
console.log('退出正常，关闭前首页加载中', loading)
