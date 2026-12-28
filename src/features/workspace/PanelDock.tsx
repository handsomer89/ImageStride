import { tr } from '../../i18n/index'
import type { ReactNode } from 'react'
import InspectorWindow from './InspectorWindow'
import type { Workspace } from './useWorkspace'
import { Divider, PanelBar, ShelfBar, boxStyle } from './Dock'

export default function PanelDock({
  ws,
  children,
  shelf,
  active,
  blocked,
}: {
  ws: Workspace
  children: ReactNode
  shelf?: ReactNode
  active: string
  blocked: boolean
}) {
  const { grid: g, layout: l } = ws
  if (ws.external)
    return (
      <>
        <InspectorWindow ws={ws} popup={ws.external} active={active} blocked={blocked}>
          {children}
        </InspectorWindow>
        {shelf && (
          <section
            className="inspector look-shelf ws-standalone-shelf"
            aria-label={tr('快捷预设')}
            data-dual="true"
          >
            <ShelfBar ws={ws} />
            {shelf}
            <Divider ws={ws} part="presets" />
          </section>
        )}
      </>
    )
  const floating = l.panel === 'floating'
  const panel = g.boxes.panel!,
    presets = g.boxes.presets
  const separate = presets && { ...boxStyle(presets), left: presets.x - panel.x, top: presets.y - panel.y }
  return (
    <aside
      className="ws-panel"
      aria-label={tr('精修工作区')}
      data-edge={l.panel}
      data-folded={g.panelCollapsed}
      style={floating ? boxStyle(g.float) : undefined}
    >
      <PanelBar ws={ws} active={active} shelf={!!shelf && !g.dual && !g.panelCollapsed} />
      {children}
      {shelf && (!g.panelCollapsed || g.dual) && (
        <section className="inspector look-shelf" aria-label={tr('快捷预设')} data-dual={g.dual} style={separate}>
          {g.dual && <ShelfBar ws={ws} />}
          {shelf}
          {g.dual && <Divider ws={ws} part="presets" />}
        </section>
      )}
      {!g.panelCollapsed && <Divider ws={ws} part="panel" />}
      {floating && !g.panelCollapsed && <Divider ws={ws} part="panel" axis="height" />}
    </aside>
  )
}
