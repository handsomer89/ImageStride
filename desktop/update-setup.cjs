const { spawn } = require('node:child_process')
const { dirname } = require('node:path')

// The native confirmation and post-save verification must precede this call.
// Only the signed per-user NSIS package takes this path. The installer waits
// for a clean exit using customCheckAppRunning, including in the uninstaller.
function startWizard(file, start = spawn) {
  return new Promise((resolve, reject) => {
    const child = start(file, ['/S', '--updated', '--force-run', '/currentuser'], {
      cwd: dirname(file),
      detached: true,
      stdio: 'ignore',
      shell: false,
    })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}
module.exports = { startWizard }
