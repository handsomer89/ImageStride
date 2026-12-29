import { shortcut, tr } from '../../i18n/index'
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import {
  Bandage,
  Bookmark,
  ChevronsDown,
  ChevronsLeft,
  ChevronsRight,
  ChevronsUp,
  Crop,
  Eraser,
  FlipHorizontal2,
  Grid3x3,
  Hand,
  ImagePlus,
  Lasso,
  type LucideIcon,
  Maximize,
  RotateCcw,
  RotateCw,
  Stamp,
  Waves,
  Workflow,
} from 'lucide-react'
import type { ToolEdge } from './layout'
import './toolbox.css'

const commands = {
  import: [ImagePlus, '导入', '添加照片到当前项目', 'Control+O'],
  guides: [Grid3x3, '参考线', '在画布上显示或隐藏构图线'],
  hand: [Hand, '抓手', '拖动查看放大后的照片', 'H'],
  crop: [Crop, '裁剪', '拖动边框调整构图和宽高比', 'C'],
  liquify: [Waves, '液化', '拖动画笔调整局部轮廓'],
  heal: [Bandage, '污点修复', '点按照片，修去小污点', 'J', '污点'],
  patch: [Lasso, '修补', '圈选问题区域，拖到取样处'],
  clone: [Stamp, '仿制图章', '按住 Alt 单击取样，再涂抹', undefined, '仿制'],
  remove: [Eraser, '智能消除', '涂去杂物，自动取样修复', undefined, '消除'],
  fill: [Workflow, 'AI 生成', '选择图文模板，局部重绘、更换背景或生成图片', undefined, 'AI'],
  rotate: [RotateCw, '旋转', '顺时针旋转 90°'],
  flip: [FlipHorizontal2, '水平翻转', '左右镜像当前照片', undefined, '翻转'],
  reset: [RotateCcw, '重置效果', '清除本张调整，可撤销', undefined, '重置'],
  presets: [Bookmark, '预设', '打开或收起快捷预设', 'Shift+S'],
  zen: [Maximize, '专注', '隐藏面板，再按一次快捷键恢复', 'Tab F'],
} satisfies Record<string, [LucideIcon, string, string, string?, string?]>

export type ToolboxAction = keyof typeof commands
type Props = {
  side: ToolEdge
  labels: boolean
  desktop: boolean
  offline?: boolean
  tool: 'hand' | 'crop' | 'heal' | 'liquify'
  guides: boolean
  quickLooks: boolean
  grip: ReactNode
  onAction: (action: ToolboxAction) => void
  onLabels: (labels: boolean) => void
}

const editing: ToolboxAction[][] = [
  ['import'],
  ['guides', 'hand', 'crop', 'liquify'],
  ['heal', 'patch', 'clone', 'remove', 'fill'],
  ['rotate', 'flip'],
  ['reset', 'presets', 'zen'],
]
const web = editing.map((group) => (group.includes('heal') ? ['heal' as const] : group))

type Hint = { anchor: HTMLButtonElement; name: string; shortcut?: string }

// Always open toward the photo, including when the toolbox is docked on the right.
function ToolHint({ side, hint }: { side: ToolEdge; hint: Hint }) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const tip = box.current!
    const anchor = hint.anchor.getBoundingClientRect()
    const { width, height } = tip.getBoundingClientRect()
    const x =
      side === 'top'
        ? anchor.left + (anchor.width - width) / 2
        : side === 'left'
          ? anchor.right + 12
          : anchor.left - width - 12
    const y = side === 'top' ? anchor.bottom + 12 : anchor.top + (anchor.height - height) / 2
    tip.style.left = Math.max(8, Math.min(innerWidth - width - 8, x)) + 'px'
    tip.style.top = Math.max(8, Math.min(innerHeight - height - 8, y)) + 'px'
  }, [side, hint])
  return createPortal(
    <div ref={box} role="tooltip" className="tb-hint">
      <strong>{tr(hint.name)}</strong>
      {hint.shortcut && (
        <kbd>{shortcut(hint.shortcut.replace('Control', 'Ctrl')).replace('Tab F', 'Tab / F').replace('+', ' + ')}</kbd>
      )}
    </div>,
    document.body,
  )
}

function useHints() {
  const [hint, setHint] = useState<Hint>()
  const pending = useRef<number>(undefined)
  function dismiss() {
    clearTimeout(pending.current)
    setHint(undefined)
  }
  useEffect(() => {
    const events = ['resize', 'blur', 'keydown', 'pointerdown'] as const
    for (const key of events) window.addEventListener(key, dismiss, true)
    return () => {
      clearTimeout(pending.current)
      for (const key of events) window.removeEventListener(key, dismiss, true)
    }
  }, [])
  function describe(name: string, description: string, shortcut?: string) {
    function show(anchor: HTMLButtonElement, delay: number) {
      dismiss()
      pending.current = window.setTimeout(() => {
        if (anchor.isConnected && anchor.offsetWidth && anchor.matches(':hover, :focus-visible'))
          setHint({ anchor, name, shortcut })
      }, delay)
    }
    return {
      'aria-keyshortcuts': shortcut,
      'aria-description': tr(description),
      onPointerEnter: (e: PointerEvent<HTMLButtonElement>) => {
        if (e.pointerType === 'mouse' && !e.buttons) show(e.currentTarget, 360)
      },
      onPointerLeave: dismiss,
      onFocus: (e: FocusEvent<HTMLButtonElement>) => {
        if (e.currentTarget.matches(':focus-visible')) show(e.currentTarget, 50)
      },
      onBlur: dismiss,
    }
  }
  return { hint, describe }
}

export default function Toolbox({
  side,
  labels,
  desktop,
  offline,
  tool,
  guides,
  quickLooks,
  grip,
  onAction,
  onLabels,
}: Props) {
  const { hint, describe } = useHints()
  const groups = desktop ? editing : web
  const pressed: Partial<Record<ToolboxAction, boolean>> = {
    guides,
    hand: tool === 'hand',
    crop: tool === 'crop',
    liquify: tool === 'liquify',
    heal: tool === 'heal',
  }
  const Toggle =
    side === 'top'
      ? labels
        ? ChevronsUp
        : ChevronsDown
      : labels === (side === 'right')
        ? ChevronsRight
        : ChevronsLeft
  const toggleLabel = labels ? '收起工具名称' : '显示工具名称'
  function render(action: ToolboxAction) {
    const [Icon, name, description, shortcut, short] = commands[action]
    const active = action === 'presets' ? quickLooks : pressed[action]
    const help = action === 'guides' && tool === 'crop' ? '显示或隐藏构图线，按 O 切换样式' : description
    return (
      <button
        type="button"
        key={action}
        className={
          'tb-key' + (active ? ' active' : '') + (action === 'fill' ? ' is-gen-tool is-intensive' : '')
        }
        data-action={action}
        disabled={offline && action !== 'import' && action !== 'zen'}
        data-short={tr(short) ?? tr(name)}
        aria-label={tr(name)}
        aria-pressed={pressed[action]}
        aria-expanded={action === 'presets' ? quickLooks : undefined}
        {...describe(name, help, shortcut)}
        onClick={() => onAction(action)}
      >
        <Icon aria-hidden="true" />
        {tr(name)}
      </button>
    )
  }
  return (
    <div
      className="tools ws-toolbox"
      data-side={side}
      data-labels={labels}
      role="group"
      aria-label={tr('画布工具')}
    >
      <div className="tb-handle">{grip}</div>
      <button
        type="button"
        className="tb-toggle"
        aria-label={tr(toggleLabel)}
        aria-expanded={labels}
        {...describe(toggleLabel, labels ? '只显示工具图标，给画布留出空间' : '在图标旁显示工具名称')}
        onClick={() => onLabels(!labels)}
      >
        <Toggle aria-hidden="true" />
      </button>
      <div className="tb-actions" data-full={desktop}>
        {groups.map((group, i) => (
          <Fragment key={group[0]}>
            {i > 0 && <span className="tb-rule" aria-hidden="true" data-end={i === groups.length - 1} />}
            {group.map(render)}
          </Fragment>
        ))}
      </div>
      {hint && <ToolHint side={side} hint={hint} />}
    </div>
  )
}
