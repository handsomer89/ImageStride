import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Check, Eye, EyeOff, LayoutPanelLeft, Plus, RotateCcw, Trash2, X } from 'lucide-react'
import { arrange } from './geometry'
import {
  cleanName,
  labels,
  names,
  positions,
  starters,
  standard,
  sameLayout,
  type Layout,
  type Part,
} from './layout'
import type { Workspace } from './useWorkspace'
import './menu.css'

export function LayoutButton({ ws }: { ws: Workspace }) {
  return (
    <button
      type="button"
      className="ws-layout-button"
      ref={ws.trigger}
      aria-label="工作区布局"
      aria-haspopup="dialog"
      aria-expanded={ws.menu?.part === 'layout'}
      title="工作区布局 · Ctrl + Shift + L"
      aria-keyshortcuts="Control+Shift+L"
      onClick={(e) => ws.show('layout', e.currentTarget)}
    >
      <LayoutPanelLeft size={17} aria-hidden="true" />
    </button>
  )
}

function Mini({ value }: { value: Layout }) {
  const { boxes, photo } = arrange(value, { width: 1440, height: 850 })
  return (
    <svg viewBox="0 0 144 85" aria-hidden="true" className="ws-mini">
      <rect fill="currentColor" opacity=".05" width="144" height="85" rx="6" />
      <rect
        x={photo.x / 10 + 4}
        y={photo.y / 10 + 4}
        width={photo.width / 10 - 8}
        height={photo.height / 10 - 8}
        fill="currentColor"
        opacity=".13"
        rx="2"
      />
      {Object.entries(boxes).map(([kind, box]) => (
        <rect
          key={kind}
          x={box.x / 10 + 1}
          y={box.y / 10 + 1}
          width={Math.max(4, box.width / 10 - 2)}
          height={Math.max(4, box.height / 10 - 2)}
          fill="currentColor"
          opacity={kind === 'tools' ? 1 : 0.78}
          rx="1"
        />
      ))}
    </svg>
  )
}

function Placement({
  part,
  ws,
  quick,
  desktop,
}: {
  part: Part
  ws: Workspace
  quick: boolean
  desktop: boolean
}) {
  const value = ws.layout
  const visible =
    part === 'tools'
      ? !value.hideTools
      : part === 'film'
        ? !value.filmCollapsed
        : part === 'presets'
          ? ws.looks
          : !ws.grid.panelCollapsed
  const optional = part === 'tools' || part === 'presets'
  const action = (visible ? (optional ? '隐藏' : '收起') : optional ? '显示' : '展开') + names[part]
  const hotkey =
    part === 'panel' ? 'Ctrl + B' : part === 'film' ? 'Ctrl + J' : part === 'presets' ? 'Shift + S' : ''
  return (
    <div className="ws-row" data-for={part}>
      <span>{names[part]}</span>
      <div className="ws-options" role="group" aria-label={names[part] + '位置'}>
        {positions[part].map((id) => (
          <button
            key={id}
            title={id === 'auto' ? '跟随参数面板，宽屏并排，窄屏共用参数区' : undefined}
            aria-pressed={value[part] === id && !(part === 'panel' && desktop && value.external)}
            onClick={() => {
              ws.dock(part, id)
              if (quick || (part === 'panel' && ws.external)) ws.close()
            }}
          >
            {labels[id]}
          </button>
        ))}
        {part === 'panel' && desktop && (
          <button
            aria-pressed={value.external}
            title="独立窗口，可拖到副屏"
            onClick={ws.external ? ws.attach : ws.detach}
          >
            独立窗
          </button>
        )}
      </div>
      <button
        className="ws-icon"
        aria-label={action}
        title={action + (hotkey ? ' · ' + hotkey : '')}
        onClick={() => {
          if (part === 'film') ws.toggleFilm()
          else if (part === 'panel') ws.togglePanel()
          else if (part === 'presets') {
            if (visible) ws.toggleShelf(false)
            else ws.dock('presets', value.presets)
          } else ws.set({ hideTools: visible })
          if (quick) ws.close()
        }}
      >
        {visible ? <Eye size={16} /> : <EyeOff size={16} />}
      </button>
    </div>
  )
}

function Personal({ ws }: { ws: Workspace }) {
  const [naming, show] = useState(false),
    [name, type] = useState(''),
    [remove, ask] = useState<string>()
  const key = cleanName(name)
  const exists = ws.saved.some((item) => item.name === key)
  function cancel() {
    show(false)
    type('')
  }
  return (
    <div className="ws-personal">
      <div className="ws-subhead">
        <strong>我的布局</strong>
        {!naming && (
          <button
            onClick={() => {
              ask(undefined)
              show(true)
            }}
          >
            <Plus size={14} />
            保存当前布局
          </button>
        )}
      </div>
      {naming && (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            if (key) {
              ws.store(key)
              cancel()
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault()
              cancel()
            }
          }}
        >
          <input
            autoFocus
            aria-label="布局名称"
            value={name}
            maxLength={32}
            placeholder="输入布局名称"
            onChange={(e) => type(e.currentTarget.value)}
          />
          <button type="submit" className="primary" disabled={!key}>
            {exists ? '更新同名布局' : '保存'}
          </button>
          <button type="button" className="ws-icon" onClick={cancel} aria-label="取消命名">
            <X size={15} />
          </button>
        </form>
      )}
      {!!ws.saved.length && (
        <div className="ws-custom-list">
          {ws.saved.map((item) => {
            const selected = sameLayout(item.value, ws.layout)
            return (
              <div key={item.name} className="ws-saved">
                <button
                  title={'使用布局「' + item.name + '」'}
                  aria-pressed={selected}
                  onClick={() => {
                    ws.set(item.value)
                    ws.close()
                  }}
                >
                  <span>{item.name}</span>
                  {selected && <Check size={14} />}
                </button>
                {remove === item.name ? (
                  <>
                    <button
                      className="ws-confirm"
                      onClick={() => {
                        ws.forget(item.name)
                        ask(undefined)
                      }}
                    >
                      确认删除
                    </button>
                    <button onClick={() => ask(undefined)}>取消</button>
                  </>
                ) : (
                  <button
                    className="ws-icon"
                    title="删除布局"
                    onClick={() => {
                      cancel()
                      ask(item.name)
                    }}
                    aria-label={'删除布局「' + item.name + '」'}
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function navigate(e: KeyboardEvent<HTMLDialogElement>) {
  if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || !(e.target instanceof HTMLButtonElement)) return
  const row = '.ws-starters,.ws-options'
  const group = e.target.closest<HTMLElement>(row)
  if (!group) return
  const buttons = [...group.querySelectorAll('button')]
  const index = buttons.indexOf(e.target)
  let next: HTMLButtonElement | null | undefined
  if (e.key === 'Home') next = buttons[0]
  if (e.key === 'End') next = buttons.at(-1)
  if (e.key === 'ArrowLeft') next = buttons.at(index - 1)
  if (e.key === 'ArrowRight') next = buttons[(index + 1) % buttons.length]
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>(row)]
    const to = rows.indexOf(group) + (e.key === 'ArrowUp' ? -1 : 1)
    const target = rows.at(to % rows.length)!
    next =
      target.querySelector<HTMLButtonElement>('button[aria-pressed="true"]') ?? target.querySelector('button')
  }
  if (next) {
    next.focus()
    e.preventDefault()
  }
}

export function LayoutMenu({ ws, desktop }: { ws: Workspace; desktop: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  const { part, anchor } = ws.menu!
  const quick = part !== 'layout'
  useLayoutEffect(() => {
    const dialog = ref.current!
    const bounds = anchor.getBoundingClientRect()
    function place() {
      const { width, height } = dialog.getBoundingClientRect()
      const below = Math.max(48, bounds.bottom + 5)
      const top = below + height < innerHeight ? below : bounds.top - height - 5
      dialog.style.left =
        Math.max(
          8,
          Math.min(
            innerWidth - width - 8,
            quick ? bounds.left + bounds.width / 2 - width / 2 : bounds.left - 4,
          ),
        ) + 'px'
      dialog.style.top =
        Math.max(48, Math.min(innerHeight - height - 8, top >= 48 ? top : innerHeight - height - 8)) + 'px'
    }
    dialog.showModal()
    place()
    const observer = new ResizeObserver(place)
    observer.observe(dialog)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('resize', place)
      observer.disconnect()
      dialog.close()
    }
  }, [part, anchor])
  const title = quick ? names[part] + '布局' : '工作区布局'
  return (
    <dialog
      ref={ref}
      className="ws-menu"
      data-quick={quick}
      aria-label={title}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.ctrlKey && e.shiftKey && e.code === 'KeyL') {
          e.preventDefault()
          ws.close()
        } else navigate(e)
      }}
      onCancel={ws.close}
      onClick={(e) => {
        if (e.target === e.currentTarget) ws.close()
      }}
    >
      <section>
        <div className="ws-title">
          <strong>{title}</strong>
          {ws.external && <small>参数已独立</small>}
          <button className="ws-icon" aria-label="关闭布局" onClick={ws.close}>
            <X size={16} />
          </button>
        </div>
        {!quick && (
          <div className="ws-starters">
            {starters.map(({ title, hint, value }) => (
              <button
                key={title}
                title={hint}
                aria-pressed={sameLayout(ws.layout, value)}
                onClick={() => ws.set(value)}
              >
                <Mini value={value} />
                {title}
              </button>
            ))}
          </div>
        )}
        <div className="ws-arrange">
          {(quick ? [part] : (['tools', 'panel', 'film', 'presets'] as Part[])).map((section) => (
            <Placement key={section} part={section} ws={ws} quick={quick} desktop={desktop} />
          ))}
          {ws.external && (!quick || part === 'panel') && (
            <div className="ws-external-actions">
              <button onClick={ws.moveWindow}>切换屏幕</button>
              <button onClick={ws.attach}>收回主窗</button>
            </div>
          )}
          {(!quick || part === 'tools') && (
            <label className="ws-names">
              <input
                type="checkbox"
                checked={ws.layout.toolNames}
                onChange={(e) => ws.set({ toolNames: e.target.checked, hideTools: false })}
              />
              显示工具名称
            </label>
          )}
          {quick && part === 'presets' && (
            <p>预设默认在左侧。两侧空间不足时暂时收起参数面板，关闭预设后恢复。</p>
          )}
        </div>
        {!quick && <Personal ws={ws} />}
        <footer>
          {!ws.local && <span role="status">本次更改仅在当前窗口生效</span>}
          {quick ? (
            <button
              onClick={() => {
                if (ws.trigger.current) ws.show('layout', ws.trigger.current)
              }}
            >
              全部布局
            </button>
          ) : (
            <button onClick={() => ws.set(standard)} title="恢复本页默认布局，保留已命名的布局">
              <RotateCcw size={13} />
              恢复默认
            </button>
          )}
        </footer>
      </section>
    </dialog>
  )
}
