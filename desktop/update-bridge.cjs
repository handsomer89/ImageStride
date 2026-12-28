'use strict'

const { tr } = require('./locale.cjs')

// Installation has its own handshake. It must never inherit the normal
// close timeout or an "exit without saving" decision from an earlier close.
function updateBridge({ updater, dialog, win, busy, finish }) {
  let locked = false
  async function requestInstall() {
    const state = updater.snapshot()
    if (
      locked ||
      busy() ||
      state.phase !== 'ready' ||
      !state.verified ||
      !['setup', 'portable'].includes(state.kind)
    )
      return 'busy'
    locked = true
    try {
      const answer = dialog.showMessageBoxSync(win, {
        type: 'question',
        title: 'ImageStride ' + state.version,
        message: tr('更新并重新启动 ImageStride？'),
        detail: tr('项目已保存。程序将退出，应用已校验的更新后重新打开。'),
        buttons: [tr('取消'), tr('更新并重启')],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      if (answer !== 1) return 'cancel'
      if (busy()) return 'busy'
      win.setEnabled(false)
      if (!(await updater.install())) return 'failed'
      finish()
      return 'started'
    } finally {
      locked = false
      if (!win.isDestroyed()) win.setEnabled(true)
    }
  }
  return {
    get locked() {
      return locked
    },
    handlers: {
      updateSnapshot: updater.snapshot,
      updateCheck: updater.check,
      updateCancel: updater.cancel,
      updateDownload: updater.download,
      updateReveal: updater.reveal,
      updatePage: updater.openReleases,
      updateRequestInstall: requestInstall,
    },
  }
}
module.exports = { updateBridge }
