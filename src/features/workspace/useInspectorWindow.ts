import { tr } from '../../i18n/index'
import { useLayoutEffect, useRef, useState } from 'react'

// Keep one React tree and one image pipeline. Only the DOM nodes of the
// inspector live in this window. Never load an editor, preload API or script.
function prepare(popup: Window) {
  popup.opener = null
  const view = popup.document
  for (const style of document.querySelectorAll('style,link[rel="stylesheet"]'))
    view.head.append(view.importNode(style, true))
  view.body.style.margin = '0'
  view.body.style.background = 'var(--panel)'
  function theme() {
    const from = document.documentElement
    const to = view.documentElement
    to.lang = from.lang
    view.title = tr('参数面板') + ' · ImageStride'
    to.dataset.theme = from.dataset.theme ?? ''
    to.style.setProperty('--accent', from.style.getPropertyValue('--accent'))
  }
  theme()
  const observer = new MutationObserver(theme)
  observer.observe(document.documentElement, { attributeFilter: ['data-theme', 'style', 'lang'] })
  return () => observer.disconnect()
}

export function useInspectorWindow(enabled: boolean, restore: (failed: boolean) => void) {
  const onReturn = useRef(restore)
  const [external, setExternal] = useState<Window>()
  useLayoutEffect(() => {
    onReturn.current = restore
  })
  useLayoutEffect(() => {
    if (!enabled) {
      setExternal(undefined)
      return
    }
    let popup: Window | null = null
    let clean: (() => void) | undefined
    let live = true
    function returned() {
      if (!live) return
      live = false
      setExternal(undefined)
      onReturn.current(false)
    }
    function checkClosed() {
      if (popup?.closed) returned()
    }
    try {
      popup = window.open('about:blank', 'ImageStrideInspector', 'popup=yes')
      if (!popup || popup.closed) throw Error('无法打开独立窗口')
      clean = prepare(popup)
      popup.addEventListener('pagehide', returned)
      window.addEventListener('focus', checkClosed)
      setExternal(popup)
    } catch {
      clean?.()
      popup?.close()
      setExternal(undefined)
      onReturn.current(true)
      return
    }
    return () => {
      live = false
      clean?.()
      window.removeEventListener('focus', checkClosed)
      if (popup && !popup.closed) {
        popup.removeEventListener('pagehide', returned)
        popup.close()
      }
    }
  }, [enabled])
  return enabled && external && !external.closed ? external : undefined
}
