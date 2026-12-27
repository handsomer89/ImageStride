import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import {
  readPreferences,
  saveLayout,
  workspaceKey,
  dockPatch,
  type Layout,
  type Part,
  type Point,
  type Box,
} from './layout.ts'
import { arrange, dockAt, floatAt, type Position } from './geometry.ts'
import { capture } from './pointer.ts'
import { useInspectorWindow } from './useInspectorWindow'
import { desktop } from '../../platform/desktop'

type Menu = { part: Part | 'layout'; anchor: HTMLElement }
export type Drop = { part: Part; at: Point; position?: Position; box?: Box; proposal?: Partial<Layout> }
export type Workspace = ReturnType<typeof useWorkspace>

function initial() {
  try {
    return readPreferences(localStorage.getItem(workspaceKey))
  } catch {
    return readPreferences()
  }
}

export function useWorkspace(editing: boolean, say: (message: string) => void) {
  const container = useRef<HTMLElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [prefs, write] = useState(initial)
  const [local, setLocal] = useState(true)
  const [menu, open] = useState<Menu>()
  const [drop, setDrop] = useState<Drop>()
  const [preview, setPreview] = useState<Layout>()
  const abort = useRef<(() => void) | null>(null)
  const [room, setRoom] = useState(() => ({ width: window.innerWidth, height: window.innerHeight - 50 }))
  const current = prefs.edit
  const layout = preview ?? current
  const requested = layout.showPresets
  const external = useInspectorWindow(
    !!desktop && editing && current.external && !current.collapsed,
    (failed) => {
      write((prev) => ({ ...prev, edit: { ...prev.edit, external: false, collapsed: false } }))
      if (failed) say('独立窗口未能打开，参数面板已回到主窗口')
    },
  )
  const grid = arrange(layout, room, requested, !!external)
  const looks = requested && (!layout.collapsed || grid.dual)
  // Persist only finished changes. A window resize, focus mode or project
  // switch should never rewrite a layout, nor write to the photo database.
  const previous = useRef(prefs)
  useEffect(() => {
    if (prefs === previous.current) return
    previous.current = prefs
    try {
      localStorage.setItem(workspaceKey, JSON.stringify(prefs))
      setLocal(true)
    } catch {
      setLocal(false)
    }
  }, [prefs])
  useLayoutEffect(() => {
    const root = container.current
    if (!root || !editing) return
    const measure = () => {
      const width = root.clientWidth,
        height = root.clientHeight
      if (width && height)
        setRoom((old) => (old.width === width && old.height === height ? old : { width, height }))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    return () => observer.disconnect()
  }, [editing])
  useLayoutEffect(() => {
    if (!editing) open(undefined)
    return () => {
      abort.current?.()
      abort.current = null
    }
  }, [editing])
  const set = (patch: Partial<Layout>) => {
    setPreview(undefined)
    write((prev) => ({ ...prev, edit: { ...prev.edit, ...patch } }))
  }
  function store(name: string) {
    write((prev) => saveLayout(prev, name, prev.edit))
  }
  function forget(name: string) {
    write((prev) => ({ ...prev, saved: prev.saved.filter((item) => item.name !== name) }))
  }
  function show(part: Menu['part'], anchor: HTMLElement) {
    if (editing && !abort.current) open({ part, anchor })
  }
  function close() {
    open(undefined)
  }
  function expandPanel() {
    if (!grid.panelCollapsed) return
    // If the two docks cannot fit together, the most recently opened one wins.
    const hideShelf =
      current.showPresets && arrange({ ...current, collapsed: false }, room, true, !!external).panelCollapsed
    set({ collapsed: false, showPresets: current.showPresets && !hideShelf })
  }
  function detach() {
    if (!desktop) return
    close()
    set({ external: true, collapsed: false })
  }
  function attach() {
    close()
    set({ external: false, collapsed: false })
    window.focus()
  }
  async function moveWindow() {
    if (!desktop || !external) return
    close()
    try {
      if (!(await desktop.moveInspector())) say('仅检测到一块屏幕，已找回独立面板')
    } catch {
      say('无法切换屏幕，请拖动独立窗口或收回面板')
    }
  }
  function toggleShelf(visible: boolean) {
    write((prev) =>
      prev.edit.showPresets === visible ? prev : { ...prev, edit: { ...prev.edit, showPresets: visible } },
    )
  }
  function togglePanel() {
    if (grid.panelCollapsed) expandPanel()
    else set({ collapsed: true })
  }
  function toggleFilm() {
    set({ filmCollapsed: !current.filmCollapsed })
  }
  function dock(part: Part, position: Position) {
    const patch = dockPatch(current, part, position)
    if (
      part === 'presets' &&
      current.collapsed &&
      !arrange({ ...current, ...patch }, room, true, !!external).dual
    )
      patch.collapsed = false
    set(patch)
  }
  function drag(e: ReactPointerEvent<HTMLButtonElement>, part: Part, onMoved: () => void) {
    if (e.button !== 0 || !e.isPrimary || abort.current || !container.current) return
    const root = container.current.getBoundingClientRect(),
      start = { x: e.clientX, y: e.clientY }
    const bounds = grid.boxes[part] ?? grid.boxes.panel
    const wasFloating = part === 'panel' && current.panel === 'floating'
    let dragging = false
    const to = (p: Point): Drop | undefined => {
      if (!dragging && Math.hypot(p.x - start.x, p.y - start.y) < 6) return
      dragging = true
      onMoved()
      const at = { x: p.x - root.x, y: p.y - root.y }
      const position = dockAt(part, at, room, wasFloating)
      if (!position) return { part, at }
      const proposal = dockPatch(current, part, position)
      if (position === 'floating') {
        const f = grid.float
        const x = wasFloating ? f.x + p.x - start.x : at.x - f.width / 2
        const y = wasFloating ? f.y + p.y - start.y : at.y - 12
        proposal.floating = { ...current.floating, ...floatAt(room, { ...f, x, y }) }
      }
      const after = arrange({ ...current, ...proposal }, room, requested, !!external)
      const box = after.boxes[part] ?? (part === 'presets' ? after.boxes.panel : bounds)
      return { part, at, position, box, proposal }
    }
    function cancel() {
      abort.current = null
      setDrop(undefined)
    }
    abort.current = capture(e, {
      move: (p) => setDrop(to(p)),
      finish: (p) => {
        const result = to(p)
        cancel()
        if (result?.proposal) set(result.proposal)
      },
      cancel,
    })
  }
  function resize(e: ReactPointerEvent<HTMLElement>, change: (dx: number, dy: number) => Partial<Layout>) {
    if (e.button !== 0 || !e.isPrimary || abort.current) return
    const x = e.clientX,
      y = e.clientY
    const delta = (p: Point) => change(Math.round(p.x - x), Math.round(p.y - y))
    function cancel() {
      abort.current = null
      setPreview(undefined)
    }
    abort.current = capture(e, {
      move: (p) => setPreview({ ...current, ...delta(p) }),
      finish: (p) => {
        cancel()
        if (Math.abs(p.x - x) >= 1 || Math.abs(p.y - y) >= 1) set(delta(p))
      },
      cancel,
    })
  }
  return {
    container,
    trigger,
    grid,
    room,
    layout,
    external,
    detach,
    attach,
    moveWindow,
    current,
    saved: prefs.saved,
    local,
    menu,
    show,
    close,
    set,
    store,
    forget,
    dock,
    drop,
    drag,
    resize,
    preview,
    expandPanel,
    togglePanel,
    toggleFilm,
    toggleShelf,
    looks,
    interacting: () => !!abort.current,
  }
}
