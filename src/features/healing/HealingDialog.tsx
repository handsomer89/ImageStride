import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Brush, Eye, Redo2, RotateCcw, Undo2, X } from 'lucide-react'
import { healingLimits, type HealingMode, type HealingStroke } from '../../engine/healing/index'
import BrushPanel, { defaults, maxDiameter, tools, type Settings } from './BrushPanel'
import HealingSurface, { type SurfaceHandle } from './HealingSurface'
import { useHealing } from './session'
import { onImage } from './viewport'
import './healing.css'

type Props = {
  image: HTMLCanvasElement
  strokes: HealingStroke[]
  mode: HealingMode
  onApply: (strokes: HealingStroke[]) => void
  onClose: () => void
}
export default function HealingDialog({ image, strokes, mode: initial, onApply, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const surface = useRef<SurfaceHandle>(null)
  const [mode, change] = useState(initial)
  const session = useHealing(image, strokes, mode)
  const {
    frame: { raw },
    last,
  } = session
  const [shape, selectShape] = useState<Partial<Record<HealingMode, boolean>>>({})
  const lasso = shape[mode] ?? false
  const [settings, save] = useState<Partial<Record<HealingMode, Settings>>>({})
  const value = settings[mode] ?? defaults(raw, mode)
  const [held, hold] = useState(false)
  const [hand, grab] = useState(false)
  const [alt, press] = useState(false)
  const [aligned, align] = useState(true)
  const [visible, display] = useState(true)
  const brush = {
    mode,
    lasso,
    radius: Math.min(healingLimits.radius, value.diameter / (2 * Math.min(raw.width, raw.height))),
    opacity: value.opacity / 100,
    feather: value.feather / 100,
  }
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    surface.current?.focus()
    const clear = () => {
      hold(false)
      press(false)
    }
    window.addEventListener('blur', clear)
    return () => {
      window.removeEventListener('blur', clear)
      node.close()
    }
  }, [])
  // Clearing, undoing or redoing can disable the button that had focus.
  // Keep the next shortcut inside this dialog, not in the parent editor.
  useLayoutEffect(() => {
    const current = document.activeElement
    if (!current || current === document.body || current.matches(':disabled')) surface.current?.focus()
  })

  const setValue = (v: Settings) => save({ ...settings, [mode]: v })
  function tool(next: HealingMode) {
    surface.current?.cancel()
    if (next !== mode) session.reset()
    grab(false)
    change(next)
  }
  function pan() {
    surface.current?.cancel()
    session.pick(undefined)
    grab(!hand)
  }
  function changeShape(enabled: boolean) {
    surface.current?.cancel()
    session.reset()
    grab(false)
    display(true)
    selectShape({ ...shape, [mode]: enabled })
  }
  function close() {
    if (surface.current?.cancel()) return
    if (session.picking) session.pick(undefined)
    else onClose()
  }
  function down(e: KeyboardEvent<HTMLDialogElement>) {
    e.stopPropagation()
    const key = e.key.toLowerCase()
    if (e.target instanceof HTMLInputElement && e.target.type === 'text') {
      if (key === 'escape') e.preventDefault()
      return
    }
    if (key === 'alt') {
      press(true)
      e.preventDefault()
      return
    }
    if (key === 'escape') {
      e.preventDefault()
      close()
      return
    }
    if (e.ctrlKey || e.metaKey) {
      if (key === 'z' || key === 'y') {
        e.preventDefault()
        if (!surface.current?.cancel()) session.jump(key === 'y' || e.shiftKey ? 1 : -1)
      }
      return
    }
    if (key === ' ' || e.code === 'Backquote') {
      if (
        e.target instanceof HTMLInputElement ||
        (e.target instanceof HTMLButtonElement && e.target.matches(':focus-visible'))
      )
        return
      e.preventDefault()
      hold(true)
    } else if (key === 'h') {
      if (!e.repeat) pan()
    } else if (key === 'l' && mode !== 'clone') {
      if (!e.repeat) changeShape(!lasso)
    } else if (!lasso && (key === '[' || key === ']')) {
      const step = Math.max(1, Math.round(value.diameter * 0.1))
      const diameter = Math.min(maxDiameter(raw), Math.max(2, value.diameter + (key === '[' ? -step : step)))
      setValue({ ...value, diameter })
    } else if (['=', '+', '-', '0', '1'].includes(key)) {
      e.preventDefault()
      surface.current?.zoom(key === '0' ? 0 : key === '1' ? 1 : key === '-' ? 'out' : 'in')
    } else if (
      key.startsWith('arrow') &&
      last?.source &&
      last.mode === mode &&
      !(e.target instanceof HTMLInputElement)
    ) {
      const step = e.shiftKey ? 10 : 1
      const dx = key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0
      const dy = key === 'arrowup' ? -step : key === 'arrowdown' ? step : 0
      e.preventDefault()
      session.replace(onImage({ x: last.source.x + dx / raw.width, y: last.source.y + dy / raw.height }))
    }
  }
  const tip =
    session.hint ||
    (held
      ? '查看本次手动修复之前的画面'
      : hand
        ? '拖动画面平移，按 H 返回画笔'
        : session.picking === 'last'
          ? '单击新位置，修改上一笔的样本'
          : alt || session.picking || (!lasso && !session.sample && mode !== 'remove')
            ? '单击选取样本，也可以按住 Alt 随时取样'
            : lasso
              ? '沿轮廓圈选目标，拖动选区到干净区域取样'
              : mode === 'remove'
                ? '涂抹待消除的内容，松开查看结果'
                : '涂抹目标区域，可拖动青色十字微调样本')
  return createPortal(
    <dialog
      className="healing-dialog"
      ref={dialog}
      aria-label="手动精修"
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onKeyDown={down}
      onKeyUp={(e) => {
        e.stopPropagation()
        if (e.key === 'Alt') press(false)
        if (e.code === 'Space' || e.code === 'Backquote') hold(false)
      }}
    >
      <header className="hs-header">
        <Brush size={18} />
        <strong>手动精修</strong>
        <span>{tools[mode].name}</span>
        <div className="hs-tools">
          <button
            aria-label="撤销"
            title="撤销 (Ctrl+Z)"
            disabled={!session.undo}
            onClick={() => session.jump(-1)}
          >
            <Undo2 size={17} />
          </button>
          <button
            aria-label="重做"
            title="重做 (Ctrl+Y)"
            disabled={!session.redo}
            onClick={() => session.jump(1)}
          >
            <Redo2 size={17} />
          </button>
          <i />
          <button aria-label="清空笔画" disabled={!session.strokes.length} onClick={session.clear}>
            <RotateCcw size={15} />
            清空
          </button>
          <button
            aria-pressed={held}
            title="按住空格查看修复前的照片"
            onPointerDown={(e) => {
              if (e.button === 0) {
                e.preventDefault()
                e.currentTarget.setPointerCapture(e.pointerId)
                hold(true)
              }
            }}
            onPointerUp={() => hold(false)}
            onLostPointerCapture={() => hold(false)}
            onKeyDown={(e) => {
              if (e.key === ' ' || e.key === 'Enter') {
                e.preventDefault()
                hold(true)
              }
            }}
            onKeyUp={() => hold(false)}
            onBlur={() => hold(false)}
          >
            <Eye size={16} />
            按住原图
          </button>
        </div>
        <button aria-label="关闭手动精修" onClick={onClose}>
          <X size={18} />
        </button>
      </header>
      <div className="hs-body">
        <HealingSurface
          ref={surface}
          session={session}
          brush={brush}
          held={held}
          picking={alt}
          aligned={aligned}
          visible={visible}
          hand={hand}
          onHand={pan}
        />
        <BrushPanel
          lasso={lasso}
          shape={changeShape}
          value={value}
          mode={mode}
          session={session}
          aligned={aligned}
          visible={visible}
          onTool={tool}
          setValue={setValue}
          align={align}
          toggle={display}
          paint={() => grab(false)}
        />
      </div>
      <footer className="hs-footer">
        <span>{session.strokes.length} 笔</span>
        <div role="status">{tip}</div>
        <small>滚轮缩放　中键平移　{lasso ? 'L 切画笔' : '[ ] 大小'}　空格原图</small>
        <button onClick={onClose}>取消</button>
        <button className="primary" disabled={!session.changed} onClick={() => onApply(session.strokes)}>
          应用
        </button>
      </footer>
    </dialog>,
    document.body,
  )
}
