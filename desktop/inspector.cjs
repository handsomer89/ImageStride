'use strict'

const path = require('node:path')
const { tr } = require('./locale.cjs')
const events = ['display-removed', 'display-metrics-changed', 'display-added']
const clamp = (v, min, max) => Math.min(max, Math.max(min, v))
const ratio = (v, span) => clamp(v / Math.max(1, span), 0, 1)

function readPosition(value) {
  if (!value || !Number.isSafeInteger(value.display)) return
  const { display, x, y, width, height } = value
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return
  return { display, x: clamp(x, 0, 1), y: clamp(y, 0, 1), width, height }
}

// Native window bounds and workArea are both in DIP, including on screens
// to the left of the primary or at a different Windows scaling level.
function place(target, owner, saved) {
  const area = target.workArea
  const minWidth = Math.min(360, area.width)
  const minHeight = Math.min(420, area.height)
  const width = clamp(Math.round(saved?.width ?? 420), minWidth, area.width)
  const height = clamp(Math.round(saved?.height ?? Math.min(1200, area.height - 64)), minHeight, area.height)
  const freeX = area.width - width
  const freeY = area.height - height
  const right = area.x <= owner.workArea.x
  const pad = Math.min(24, freeX)
  const x = saved ? Math.round(saved.x * freeX) : right ? freeX - pad : pad
  const y = saved ? Math.round(saved.y * freeY) : Math.min(target.id === owner.id ? 56 : 24, freeY)
  return { x: area.x + x, y: area.y + y, width, height, minWidth, minHeight }
}

function createInspector(main, screen, initial, enabled) {
  let child
  let saved = readPosition(initial)
  const active = () => child && !child.isDestroyed()
  const owner = (all) => {
    const id = screen.getDisplayMatching(main.getBounds()).id
    return all.find((d) => d.id === id) ?? all[0]
  }
  const displays = () => screen.getAllDisplays().filter((d) => d.workArea.width > 0 && d.workArea.height > 0)

  function placement() {
    if (active()) {
      const bounds = child.getNormalBounds()
      const { id, workArea } = screen.getDisplayMatching(bounds)
      // Store fractions of the free work area, not global pixel coordinates.
      // Reordering the monitors or changing DPI then keeps the title reachable.
      saved = {
        display: id,
        x: ratio(bounds.x - workArea.x, workArea.width - bounds.width),
        y: ratio(bounds.y - workArea.y, workArea.height - bounds.height),
        width: bounds.width,
        height: bounds.height,
      }
    }
    return saved
  }

  function reposition(cycle) {
    if (!active() || main.isDestroyed()) return false
    const all = displays()
    if (!all.length) return false
    const primary = owner(all)
    if (cycle) placement()
    const current = all.findIndex((d) => d.id === saved?.display)
    const target = cycle ? all[(current + 1) % all.length] : (all[current] ?? primary)
    const { minWidth, minHeight, ...bounds } = place(target, primary, saved)
    child.setMinimumSize(minWidth, minHeight)
    if (cycle || current < 0) {
      if (child.isMinimized()) child.restore()
      if (child.isMaximized()) child.unmaximize()
    }
    if (!child.isMaximized() && !child.isMinimized()) child.setBounds(bounds)
    placement()
    if (cycle) {
      child.show()
      child.focus()
    }
    return all.length > 1
  }

  function recover() {
    reposition(false)
  }

  function dispose() {
    if (active()) {
      placement()
      child.destroy()
    }
  }

  const wc = main.webContents
  wc.setWindowOpenHandler(({ url, frameName, postBody, features }) => {
    if (
      !enabled() ||
      active() ||
      url !== 'about:blank' ||
      frameName !== 'ImageStrideInspector' ||
      postBody ||
      (features && !/^popup(?:=yes|=true|=1)?$/i.test(features))
    )
      return { action: 'deny' }

    const all = displays()
    if (!all.length) return { action: 'deny' }
    const primary = owner(all)
    const target = all.find((d) => d.id === saved?.display) ?? all.find((d) => d.id !== primary.id) ?? primary
    return {
      action: 'allow',
      outlivesOpener: false,
      overrideBrowserWindowOptions: {
        ...place(target, primary, saved),
        title: tr('参数面板 · ImageStride'),
        icon: path.join(__dirname, 'icon.ico'),
        frame: true,
        titleBarStyle: 'default',
        titleBarOverlay: false,
        fullscreenable: false,
        autoHideMenuBar: true,
        backgroundColor: '#202124',
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          webSecurity: true,
          webviewTag: false,
        },
      },
    }
  })
  wc.on('did-create-window', (win) => {
    if (!enabled() || active()) return win.destroy()
    child = win
    // The parent exclusively renders into this empty document. A child
    // never navigates, runs a second editor, or opens windows of its own.
    const block = (e) => e.preventDefault()
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-frame-navigate', block)
    win.webContents.on('will-navigate', block)
    win.webContents.on('will-redirect', block)
    win.on('moved', placement)
    win.on('resized', placement)
    win.once('close', placement)
    for (const event of events) screen.on(event, recover)
    win.once('closed', () => {
      for (const event of events) screen.off(event, recover)
      if (child === win) child = undefined
    })
    placement()
  })
  wc.on('render-process-gone', dispose)
  wc.on('did-start-navigation', (e) => {
    if (e.isMainFrame && !e.isSameDocument) dispose()
  })
  main.once('closed', dispose)
  return { move: () => reposition(true), placement }
}

module.exports = { createInspector }
