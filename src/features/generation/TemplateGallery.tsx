import { locale, tr } from '../../i18n/index'
import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react'
import { Check, FileText, Heart, KeyRound, Search, Trash2, X } from 'lucide-react'
import { parseHubCode } from '../../core/hub'
import { ShareCode } from '../hub/HubDialog'
import { PreviewPair } from '../presets/PreviewPair'
import ToolExample from './ToolExample'
import { examples } from './examples'
import { tabs, filterEntries, type Entry, type Preferences, type Tab } from './gallery'
import type { PreviewReader } from './workflowPreviews'

const displayName = (row: Entry) => row.starter ? tr(row.workflow.name) : row.workflow.name

const toolLabels = new Map([
  ['擦除杂物', '生成式消除'],
  ['手持物替换', '局部替换'],
  ['衣物去褶皱', 'AI 衣物去皱'],
])

function usePair(previews: PreviewReader, entry?: Entry) {
  const code = entry?.code
  const preview = entry?.preview
  const subscribe = useCallback(
    (notify: () => void) => code ? previews.subscribe(code, notify, preview) : () => {},
    [previews, code, preview],
  )
  return useSyncExternalStore(subscribe, () => preview ?? (code ? previews.get(code) : undefined))
}

export function Illustration({
  previews,
  entry,
  tool,
}: {
  previews: PreviewReader
  entry?: Entry
  tool?: string
}) {
  const pair = usePair(previews, entry)
  const [broken, reject] = useState<Entry>()
  if (entry && !entry.starter) {
    if (pair && broken !== entry)
      return (
        <span className="gw-illustration gw-preview" aria-hidden="true">
          <img alt="" decoding="async" src={pair.before} onError={() => reject(entry)} />
          <img alt="" decoding="async" src={pair.after} onError={() => reject(entry)} />
        </span>
      )
    if (!tool) return <span className="gw-illustration gw-no-preview">{tr('无预览图')}</span>
    return <FileText size={19} aria-hidden="true" />
  }
  const label = entry?.example?.label ?? (tool && (toolLabels.get(tool) ?? tool))
  if (!label || !examples.has(label)) return <FileText size={19} aria-hidden="true" />
  return (
    <span className="gw-illustration" data-reverse={entry?.example?.reverse}>
      <ToolExample label={label} />
    </span>
  )
}

type Props = {
  id: string
  previews: PreviewReader
  entries: Entry[]
  current?: Entry
  prefs: Preferences
  noSource: boolean
  favorite: (entry: Entry) => void
  select: (entry: Entry) => void
  remove: (entry: Entry) => void
  hub: (initialCode?: string) => void
  close: () => void
}

export default function TemplateGallery({
  id,
  previews,
  entries,
  current,
  prefs,
  noSource,
  favorite,
  select,
  remove,
  hub,
  close,
}: Props) {
  const [tab, setTab] = useState<Tab>('所有')
  const [query, search] = useState('')
  const [highlight, preview] = useState(current?.key)
  // Pin the source explicitly. Hovering another card on the way to the
  // copy button must never change the code the user is about to share.
  const [shared, pin] = useState(current?.key)
  const results = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState<Set<string>>(() => new Set())
  const input = useRef<HTMLInputElement>(null)
  const confirmation = useRef<HTMLDialogElement>(null)
  const [pending, ask] = useState<Entry>()
  const [error, warn] = useState('')
  const rows = useMemo(() => filterEntries(entries, prefs, tab, query), [entries, prefs, tab, query])
  const code = parseHubCode(query.trim())?.kind === 'workflow' ? query.trim() : undefined
  const active = rows.find((row) => row.key === highlight) ?? rows[0]
  const pair = usePair(previews, active)
  const source = rows.find((row) => row.key === shared && row.code)
  const enabled = (row: Entry) => !noSource || row.workflow.mode === 'draw'
  useLayoutEffect(() => {
    results.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [])
  useLayoutEffect(() => {
    // Keep every button mounted for keyboard navigation. Only its two
    // pictures come and go as the card approaches the scrollable area.
    const root = results.current!
    const visible = new Set<string>()
    let live = true
    const observer = new IntersectionObserver((changes) => {
      if (!live) return
      for (const { target, isIntersecting } of changes) {
        const key = target.getAttribute('data-preview-key')!
        if (isIntersecting) visible.add(key)
        else visible.delete(key)
      }
      setNear(new Set(visible))
    }, { root, rootMargin: '60px 0px' })
    root.querySelectorAll('[data-preview-key]').forEach((card) => observer.observe(card))
    return () => {
      live = false
      observer.disconnect()
    }
  }, [rows])
  useLayoutEffect(() => {
    if (pending) confirmation.current?.showModal()
  }, [pending])
  function cancelRemoval() {
    confirmation.current?.close()
    ask(undefined)
    warn('')
  }
  function confirmRemoval() {
    if (!pending) return
    try {
      remove(pending)
      if (shared === pending.key) pin(undefined)
      cancelRemoval()
      input.current?.focus()
    } catch (e) {
      warn(e instanceof Error ? tr(e.message) : tr('删除工作流失败，请重试。'))
    }
  }
  function reset(next: Tab, term = '') {
    setTab(next)
    search(term)
    preview(undefined)
    results.current?.scrollTo(0, 0)
  }
  function move(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return
    const { key, target } = event
    if (key === 'Escape') {
      event.preventDefault()
      if (query) {
        reset(tab)
        input.current?.focus()
      } else close()
      return
    }
    const buttons = [...results.current!.querySelectorAll<HTMLButtonElement>('.gw-gallery-item:enabled')]
    if (target === input.current) {
      if (key === 'Enter' && code) {
        event.preventDefault()
        hub(code)
      } else if (key === 'Enter' && query.trim() && rows.length === 1 && enabled(rows[0])) {
        event.preventDefault()
        select(rows[0])
      } else if (key === 'ArrowDown') {
        event.preventDefault()
        buttons[0]?.focus()
      }
      return
    }
    const index = buttons.indexOf(target as HTMLButtonElement)
    if (key === 'Delete' && index >= 0) {
      event.preventDefault()
      ask(rows.filter(enabled)[index])
      return
    }
    if (index < 0 || !['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return
    event.preventDefault()
    const line = buttons[0].getBoundingClientRect().top
    const columns = buttons.filter((b) => b.getBoundingClientRect().top === line).length
    const next =
      key === 'Home'
        ? 0
        : key === 'End'
          ? buttons.length - 1
          : key === 'ArrowDown'
            ? Math.min(index + columns, buttons.length - 1)
            : key === 'ArrowUp'
              ? index - columns
              : index + (key === 'ArrowRight' ? 1 : -1)
    if (next < 0 && key === 'ArrowUp') input.current?.focus()
    else buttons[next]?.focus()
  }
  return (
    <>
      <div className="gw-gallery-shade" aria-hidden="true" onClick={close} />
      <section
        id={id}
        className="gw-gallery"
        role="dialog"
        aria-label={tr('工作流库')}
        onKeyDown={(e) => {
          e.stopPropagation()
          move(e)
        }}
      >
        <div className="gw-gallery-head">
          <div role="group" aria-label={tr('工作流列表')}>
            {tabs.map((t) => (
              <button key={t} aria-pressed={tab === t} onClick={() => reset(t)}>
                {tr(t)}
              </button>
            ))}
          </div>
          <div className="gw-gallery-search">
            <Search size={14} />
            <input
              type="search"
              aria-label={tr('搜索工作流')}
              placeholder={tr('搜索工作流或粘贴口令')}
              autoFocus
              value={query}
              ref={input}
              onChange={(e) => reset(tab, e.target.value)}
            />
            {!!query && (
              <button
                aria-label={tr('清除工作流搜索')}
                onClick={() => {
                  reset(tab)
                  input.current?.focus()
                }}
              >
                <X size={14} />
              </button>
            )}
          </div>
          <button onClick={close} aria-label={tr('收起工作流库')} title={tr('收起工作流库')}>
            <X size={17} />
          </button>
        </div>
        <div className="gw-gallery-body">
          <div className="gw-gallery-list" ref={results}>
            {rows.length ? (
              rows.map((row) => {
                const saved = prefs.favorites.includes(row.key)
                const chosen = row.key === current?.key
                const name = displayName(row)
                return (
                  <div
                    className="gw-gallery-card"
                    data-preview-key={row.code ? row.key : undefined}
                    data-preview={row === active}
                    data-active={chosen}
                    key={row.key}
                    onPointerEnter={() => preview(row.key)}
                    onFocus={() => preview(row.key)}
                  >
                    <button
                      className="gw-gallery-item"
                      aria-label={name}
                      aria-current={chosen || undefined}
                      disabled={!enabled(row)}
                      onClick={() => select(row)}
                      title={enabled(row) ? name : tr('需要先打开照片')}
                    >
                      {!row.code || near.has(row.key) ? (
                        <Illustration previews={previews} entry={row} />
                      ) : (
                        <span className="gw-illustration" aria-hidden="true" />
                      )}
                      <span>
                        <b>{name}</b>
                        <small>
                          {chosen && <Check size={12} />}
                          {!enabled(row) ? tr('需要照片') : tr(row.hint)}
                        </small>
                      </span>
                    </button>
                    {row.code && (
                      <button
                        aria-label={tr('查看「{0}」共享口令', name)}
                        title={tr('查看并复制共享口令')}
                        aria-pressed={source === row}
                        className="gw-gallery-code"
                        onClick={() => pin(source === row ? undefined : row.key)}
                      >
                        <KeyRound size={13} />
                      </button>
                    )}
                    <div className="gw-gallery-actions">
                      <button
                        aria-label={tr('收藏工作流「{0}」', name)}
                        aria-pressed={saved}
                        title={saved ? tr('取消收藏') : tr('收藏工作流')}
                        className="gw-gallery-heart"
                        onClick={() => favorite(row)}
                      >
                        <Heart size={14} fill={saved ? 'currentColor' : 'none'} />
                      </button>
                      <button
                        aria-label={tr('删除工作流「{0}」', name)}
                        aria-haspopup="dialog"
                        aria-keyshortcuts="Delete"
                        title={tr('从本机删除工作流 · Delete')}
                        className="gw-gallery-delete"
                        onClick={() => ask(row)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                )
              })
            ) : (
              <div className="gw-gallery-empty">
                <p role="status">
                  {code
                    ? tr('已识别工作流口令')
                    : query
                      ? tr('未找到相关工作流')
                      : tab === '所有'
                        ? tr('还没有工作流。可以保存当前设置，也可以导入工作流。')
                        : tab === '收藏'
                          ? tr('点工作流旁的爱心即可收藏')
                          : tr('还没有使用过的工作流')}
                </p>
                <button onClick={() => hub(query.trim())}>{code ? tr('预览工作流') : tr('导入工作流')}</button>
                {!code && tab !== '所有' && <button onClick={() => reset('所有')}>{tr('查看所有')}</button>}
              </div>
            )}
          </div>
          {active && (
            <div className="gw-gallery-detail" key={active.key}>
              {active.example && (
                <div className="gw-gallery-figure">
                  <Illustration previews={previews} entry={active} />
                  <div>
                    {active.workflow.mode === 'draw' ? (
                      tr('生图示例')
                    ) : (
                      <>
                        <span>{tr('处理前')}</span>
                        <span>{tr('处理后')}</span>
                      </>
                    )}
                  </div>
                </div>
              )}
              {!active.starter && <PreviewPair preview={pair} label={active.workflow.name} />}
              <h3>{displayName(active)}</h3>
              {active.description && <p>{tr(active.description)}</p>}
              <h4>{tr(active.starter && locale() === 'en-US' ? '生成指令（载入中文原文）' : '生成指令')}</h4>
              <p>{active.starter ? tr(active.workflow.prompt) : active.workflow.prompt}</p>
              <small>
                {(active.example || pair) && tr('图片仅为示意。')}{tr('点击工作流载入指令，确认后再生成。')}
              </small>
            </div>
          )}
        </div>
        {source?.code && (
          <div className="gw-source-code">
            <span title={displayName(source)}>{displayName(source)} {tr('· 原版口令')}</span>
            <ShareCode key={source.code} code={source.code} />
          </div>
        )}
        {pending && (
          <dialog
            ref={confirmation}
            className="gw-confirm-delete"
            aria-label={tr('删除工作流')}
            aria-describedby={id + '-remove'}
            onKeyDown={(event) => event.stopPropagation()}
            onCancel={(event) => {
              event.preventDefault()
              event.stopPropagation()
              cancelRemoval()
            }}
          >
            <strong id={id + '-remove'}>{tr('从本机删除工作流「{0}」？', displayName(pending))}</strong>
            <p>{tr('同时移除收藏和最近记录。当前编辑、生成结果和原文件都会保留。')}</p>
            <div>
              <button onClick={cancelRemoval}>{tr('取消')}</button>
              <button onClick={confirmRemoval}>{tr('确认删除')}</button>
            </div>
            {error && <p role="alert">{tr(error)}</p>}
          </dialog>
        )}
      </section>
    </>
  )
}
