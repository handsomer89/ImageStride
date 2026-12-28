import { tr } from '../../i18n/index'
import { useLayoutEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AppWindow, Monitor, PanelRightOpen } from 'lucide-react'
import type { Workspace } from './useWorkspace'
import './inspectorWindow.css'

type Props = {
  ws: Workspace
  popup: Window
  active: string
  blocked: boolean
  children: ReactNode
}

// A modal dialog only makes its own document inert. Include dialogs opened
// inside a panel (noise review, protection brushes, etc.) in the same rule.
function useMainModal(blocked: boolean) {
  const [modal, setModal] = useState(false)
  useLayoutEffect(() => {
    const update = () => setModal(!!document.querySelector('dialog:modal'))
    const observer = new MutationObserver((records) => {
      if (records.some((r) => r.type === 'attributes' || r.removedNodes.length || r.addedNodes.length))
        update()
    })
    update()
    observer.observe(document.body, { subtree: true, attributeFilter: ['open'], childList: true })
    return () => observer.disconnect()
  }, [])
  const locked = blocked || modal
  useLayoutEffect(() => {
    if (locked) window.focus()
  }, [locked])
  return locked
}

export default function InspectorWindow({ ws, popup, active, blocked, children }: Props) {
  const locked = useMainModal(blocked)
  return createPortal(
    <div
      className="studio windows ws-native"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
    >
      <div className="work ws-grid" inert={locked}>
        <aside aria-label={tr('独立参数面板')} className="ws-panel" data-edge="window" data-folded="false">
          <div className="ws-dock-bar">
            <Monitor size={14} />
            <strong>{tr(active)}</strong>
            <div className="ws-guard-shortcut" />
            <button type="button" aria-label={tr('切换屏幕')} title={tr('移到下一块屏幕')} onClick={ws.moveWindow}>
              <AppWindow size={15} />
            </button>
            <button type="button" title={tr('将参数面板放回主窗口')} onClick={ws.attach}>
              <PanelRightOpen size={14} />
              {tr('收回主窗')}
            </button>
          </div>
          {children}
        </aside>
      </div>
      {locked && (
        <button type="button" className="ws-native-blocker" onClick={() => window.focus()}>
          {tr('返回主窗口继续操作')}
        </button>
      )}
    </div>,
    popup.document.body,
  )
}
