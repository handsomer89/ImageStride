import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronsDownUp,
  ChevronsUpDown,
  Clock3,
  CopyPlus,
  FolderInput,
  Heart,
  Layers,
  ListFilter,
  Search,
  SquareCheck,
  X,
} from 'lucide-react'
import { scaledPreset, sizeOf, type Photo, type Preset } from '../../core/model'
import { captureRatio, ratioLabel } from '../../core/presets/cropRatio'
import { presetIncludes } from '../../core/presets/capture'
import {
  addEntries,
  emptyShelf,
  kindLabels,
  mainFolder,
  orders,
  readShelf,
  recordUsage,
  shelfKey,
  shelfLimit,
  stack,
  toggleFavorite,
  userItems,
  visibleItems,
  type Entry,
  type Item,
  type Kind,
  type Order,
  type Page,
  type Part,
  type Shelf,
} from '../../core/presets/library'
import type { OpenModels } from '../models/ModelCenter'
import { Slider } from '../editor/Adjust'
import PresetFiles, { downloadPreset, LocalPresetImport } from '../editor/PresetFiles'
import { presetFileName, serializePreset } from '../../core/presetFiles'
import HubDialog from '../hub/HubDialog'
import PreviewExport, { type PreviewFrames } from './PreviewExport'
import { CodeDialog, FolderDialog, ItemDialog, PackDialog } from './LibraryDialogs'
import MoveDialog from './MoveDialog'
import Popover from './Popover'
import XmpDialog from './XmpDialog'
import LookRows from './LookRows'
import { RequiredModels } from './RequiredModels'
import { PresetContents, RecipeSummary } from './PresetContents'
import type { LookApplication } from './choiceGroups'
import './lookBook.css'

type Apply = (preset: LookApplication, key?: string, strength?: number) => void
type Props = {
  photo?: Photo
  frames?: PreviewFrames
  presets: Preset[]
  onAdd: (preset: Preset) => void
  onReplace?: (presets: Preset[]) => void
  apply: Apply
  onApplySelected: Apply
  activeKey?: string
  activeStrength?: number
  onClearLook?: () => void
  save: () => void
  onOtherPaste?: () => boolean
  onDismiss?: () => void
  batchMode: boolean
  onSelectAll: () => void
  onSingle: () => void
  count: number
  openModels?: OpenModels
}
type Modal =
  | { mode: 'contents'; preset: Preset }
  | { mode: 'pack'; entries?: Item[] }
  | { mode: 'code'; source: Preset }
  | { mode: 'hub'; initialCode?: string }
  | { mode: 'export'; preset: Preset }
  | { mode: 'xmp'; preset: Preset }
  | { mode: 'folder'; folder?: string }
  | { mode: 'move'; folder?: string }
  | { mode: 'item'; item: Item; remove?: boolean }
type Pair = { active: Part; color?: Item; portrait?: Item; amounts: Record<Part, number>; withCrop?: boolean }
const scopes = ['全部', '全效果', '五官', '身形', '衣物', '生态'] as const
type Scope = (typeof scopes)[number]
const parts = ['color', 'portrait'] as const
const tabs = [
  ['mine', '全部'],
  ['favorites', '收藏'],
  ['recent', '历史'],
] as const
const suggestions = {
  mine: '点「导入」添加预设，或用「导出 → 保存当前效果为预设」。',
  favorites: '点预设右侧的爱心，把常用预设放在这里。',
  recent: '这里会保留最近使用的 20 款预设。',
}
function load(presets: Preset[]) {
  try {
    return readShelf(localStorage.getItem(shelfKey), presets)
  } catch {
    return emptyShelf()
  }
}
function setPart(pair: Pair, item: Item): Pair {
  const active = item.kind === 'full' ? pair.active : item.kind
  return { ...pair, active, [active]: item }
}
function colorRatio(pair: Pair) {
  return pair.amounts.color > 0 ? pair.color?.preset.cropRatio : undefined
}
function compose(pair: Pair, sourceRatio?: number) {
  return stack(
    pair.color && { preset: pair.color.preset, strength: pair.amounts.color },
    pair.portrait && { preset: pair.portrait.preset, strength: pair.amounts.portrait },
    pair.withCrop ? (colorRatio(pair) ?? sourceRatio) : undefined,
  )
}
function initialPair(item: Item | undefined, n: number): Pair {
  return {
    active: item?.kind === 'portrait' ? 'portrait' : 'color',
    amounts: { color: item?.kind === 'portrait' ? 100 : n, portrait: item?.kind === 'color' ? 100 : n },
    color: item?.kind !== 'portrait' ? item : undefined,
    portrait: item?.kind !== 'color' ? item : undefined,
  }
}

export default function LookBook({
  photo,
  frames,
  presets,
  onAdd,
  onReplace,
  save,
  apply,
  onApplySelected,
  onOtherPaste,
  onDismiss,
  batchMode,
  onSelectAll,
  onSingle,
  activeKey,
  activeStrength = 100,
  onClearLook,
  count,
  openModels,
}: Props) {
  const [shelf, update] = useState(() => load(presets))
  const [storageProblem, warn] = useState(false)
  const [page, go] = useState<Page>('mine')
  const [searching, setSearching] = useState(false)
  const [query, search] = useState('')
  const [folder, scope] = useState('')
  const [kind, filter] = useState<Kind | 'all'>('all')
  const [effect, chooseEffect] = useState<Exclude<Scope, '全部' | '全效果'>>()
  const quick = effect ?? (kind === 'full' ? '全效果' : kind === 'all' ? '全部' : undefined)
  const [folded, fold] = useState(() => new Set<string>())
  const [selected, pick] = useState<string>()
  const [draft, adjust] = useState<number>()
  const [pair, mix] = useState<Pair>()
  const [modal, show] = useState<Modal>()
  const [notice, say] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const reveal = useRef<string | undefined>(undefined)
  const previous = useRef(presets)
  const mine = useMemo(() => userItems(presets, shelf), [presets, shelf])
  const items = useMemo(() => {
    const filtered = visibleItems(page, mine, shelf, kind, query, folder)
    if (effect === '生态') return filtered.filter((item) => item.folder === '自然生态')
    return effect ? filtered.filter((item) => presetIncludes(item.preset).includes(effect)) : filtered
  }, [page, mine, shelf, kind, query, folder, effect])
  const active = items.find((i) => i.id === (selected ?? activeKey))
  const current = pair ? pair[pair.active] : active
  const committed = active && active.id === activeKey ? activeStrength : 100
  const amount = draft ?? committed
  const strength = pair ? pair.amounts[pair.active] : amount
  const sourceRatio = useMemo(() => {
    if (!photo) return
    const { width, height } = sizeOf(photo, false)
    return captureRatio(width / height, photo.edit.crop)
  }, [photo])
  const pairRatio = pair && (colorRatio(pair) ?? sourceRatio)
  const combined = useMemo(() => (pair ? compose(pair, sourceRatio) : undefined), [pair, sourceRatio])
  const share = pair ? combined : active?.preset
  const result = pair ? combined : active && amount ? scaledPreset(active.preset, amount) : undefined
  const picks = pair ? parts.flatMap((k) => pair[k]?.id ?? []) : []
  const sections = useMemo(() => {
    const result = new Map<string, Item[]>()
    if (page === 'mine' && !query.trim() && kind === 'all' && !effect) {
      for (const f of folder ? [folder] : shelf.folders) result.set(f, [])
    }
    for (const item of items) {
      const name = page === 'recent' ? '最近使用' : page === 'favorites' ? '收藏' : item.folder
      if (!result.has(name)) result.set(name, [])
      result.get(name)!.push(item)
    }
    return [...result.entries()]
  }, [page, folder, shelf.folders, items, kind, query, effect])
  // A draft only belongs to the selected recipe on this photo. The caller
  // confirms the active key once its complete edit has been committed.
  useLayoutEffect(() => {
    pick(undefined)
    adjust(undefined)
    mix(undefined)
  }, [photo?.id])
  useLayoutEffect(() => {
    pick(undefined)
    adjust(undefined)
  }, [activeKey, activeStrength])
  // "Save complete" is committed by the parent dialog. Reveal that new
  // recipe here just like an imported one, without applying it a second time.
  useLayoutEffect(() => {
    const before = previous.current
    previous.current = presets
    if (
      before === presets ||
      reveal.current ||
      presets.length !== before.length + 1 ||
      presets[1] !== before[0]
    )
      return
    const created = mine.find((item) => item.index === 0)
    if (created) afterEdit(created.id)
  }, [presets, mine])
  useLayoutEffect(() => {
    if (!reveal.current || current?.id !== reveal.current || page !== 'mine') return
    reveal.current = undefined
    list.current?.querySelector('.lb-cell.is-current')?.scrollIntoView({ block: 'nearest' })
  }, [page, current])
  useLayoutEffect(() => {
    // Opening the strength controls reduces the height of the list. Keep a
    // newly applied row in view, without redirecting ordinary search or scroll.
    if (!activeKey || current?.id !== activeKey) return
    list.current?.querySelector('.lb-cell.is-current')?.scrollIntoView({ block: 'nearest' })
  }, [activeKey, photo?.id])
  const expanded = sections.some(([name]) => !folded.has(name))
  const filterName = [folder, kind === 'all' ? '' : kindLabels[kind]].filter(Boolean).join(' · ')
  function updateShelf(next: Shelf) {
    update(next)
    try {
      const content = JSON.stringify(next)
      if (content.length > shelfLimit) throw Error('预设库索引过大')
      localStorage.setItem(shelfKey, content)
      warn(false)
    } catch {
      warn(true)
    }
  }
  useEffect(() => {
    if (!notice) return
    const id = window.setTimeout(() => say(''), 3000)
    return () => window.clearTimeout(id)
  }, [notice])
  function exit() {
    show(undefined)
  }
  function open(next: Modal) {
    show(next)
  }
  function resetList() {
    fold(new Set())
    pick(undefined)
    adjust(undefined)
    if (list.current) list.current.scrollTop = 0
  }
  function clearFilters() {
    resetList()
    search('')
    scope('')
    filter('all')
    chooseEffect(undefined)
  }
  function shortcut(scope: Scope) {
    clearFilters()
    if (scope === '全部' || scope === quick) return
    if (scope === '全效果') filter('full')
    else chooseEffect(scope)
  }
  function setPage(next: Page, id?: string) {
    clearFilters()
    go(next)
    pick(id)
  }
  function afterEdit(id?: string) {
    exit()
    mix(undefined)
    reveal.current = id
    setPage('mine', id)
  }
  function add(entries: Entry[]) {
    const next = addEntries(presets, shelf, entries)
    if (onReplace) onReplace(next.presets)
    else [...next.incoming].reverse().forEach((p) => onAdd(p))
    updateShelf(next.shelf)
    afterEdit(next.id)
    return next.incoming
  }
  function select(item: Item) {
    if (item.id !== active?.id) adjust(undefined)
    pick(item.id)
  }
  function dispatch(preset: LookApplication, ids: string[], batch: boolean, whole?: Item, percent?: number) {
    if (!count) return
    updateShelf(recordUsage(shelf, ids))
    const run = batch ? onApplySelected : apply
    if (whole) run(preset, whole.id, percent)
    else run(preset)
  }
  function choose(item: Item) {
    if (pair) {
      mix(setPart(pair, item))
      return
    }
    // A normal row always requests its original complete recipe, including
    // legacy linked controls. Never carry another recipe's intensity into it.
    select(item)
    adjust(undefined)
    dispatch(scaledPreset(item.preset, 100), [item.id], batchMode, item, 100)
  }
  function details(item: Item) {
    select(item)
    const n = item.id === active?.id ? amount : item.id === activeKey ? activeStrength : 100
    open({ mode: 'contents', preset: scaledPreset(item.preset, n) })
  }
  function useLook(batch = batchMode, subset?: LookApplication) {
    const preset = subset ?? result
    if (!preset) return
    const ids = pair
      ? parts.flatMap((k) => (pair[k] && pair.amounts[k] ? pair[k].id : []))
      : active
        ? [active.id]
        : []
    dispatch(preset, ids, batch, pair || subset ? undefined : active, amount)
  }
  function intensity(n: number) {
    // A slider or number edit is local until the explicit strength action.
    if (pair) mix({ ...pair, amounts: { ...pair.amounts, [pair.active]: n } })
    else adjust(n)
  }
  function toggleSearch() {
    if (searching && (query || filterName || effect)) clearFilters()
    setSearching(!searching)
  }
  const changed = !!active && amount !== committed
  return (
    <div
      className="lb-book"
      onKeyDown={(e) => {
        if (e.key === 'Tab') e.stopPropagation()
      }}
    >
      <div className="lb-tools">
        <PresetFiles
          heading="预设"
          count={items.length}
          capture={save}
          onOtherPaste={modal ? undefined : onOtherPaste}
          active={share}
          code={(source) => open({ mode: 'code', source })}
          hub={(initialCode) => open({ mode: 'hub', initialCode })}
          exportFile={(preset) => open({ mode: 'export', preset })}
          pack={() => open({ mode: 'pack' })}
          xmp={(preset) => open({ mode: 'xmp', preset })}
          canPack={items.length > 0}
          onDismiss={onDismiss}
        />
        {!count && <p role="status">没有可见照片，请先清除照片筛选。</p>}
        {batchMode && (
          <div className="lb-batch-scope" role="group" aria-label="预设应用范围">
            <strong title="点预设应用到已选照片，保留各张手调" aria-live="polite">
              已选 {count} 张
            </strong>
            <button type="button" onClick={onSelectAll} title="全选可见照片 · Ctrl+A">
              全选可见
            </button>
            <button type="button" onClick={onSingle} title="只选当前照片 · Ctrl+D">
              只选本张
            </button>
          </div>
        )}
        <div role="group" aria-label="预设来源" className="look-tab">
          {tabs.map(([key, label]) => (
            <button
              key={key}
              className={key === page ? 'active' : ''}
              aria-label={label}
              title={label}
              aria-pressed={key === page}
              onClick={() => setPage(key)}
            >
              {key === 'favorites' ? <Heart size={15} /> : key === 'recent' ? <Clock3 size={15} /> : label}
            </button>
          ))}
          <button
            className="lb-combine"
            aria-label={pair ? '退出组合' : '组合预设'}
            aria-pressed={!!pair}
            onClick={() => mix(pair ? undefined : initialPair(active, amount))}
            title="分别选择色彩和人像预设，独立设置强度"
          >
            <Layers size={14} />
            {pair ? '退出' : '组合'}
          </button>
          <button
            className="lb-find"
            aria-label="查找预设"
            title="搜索、筛选与排序"
            aria-expanded={searching}
            onClick={toggleSearch}
          >
            <Search size={15} />
          </button>
        </div>
        {searching && (
          <>
            <div className="lb-filters">
              <div className="lb-search">
                <Search size={14} />
                <input
                  type="search"
                  autoFocus
                  value={query}
                  placeholder="搜索预设、关键词或效果"
                  aria-label="搜索预设"
                  maxLength={50}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
                      e.stopPropagation()
                      e.preventDefault()
                      if (query || filterName || effect) clearFilters()
                      else setSearching(false)
                    }
                  }}
                  onChange={(e) => {
                    resetList()
                    search(e.target.value)
                  }}
                />
                {filterName && (
                  <button
                    className="lb-filter-tag"
                    aria-label="移除分类与类型筛选"
                    title={filterName + ' · 点击移除'}
                    onClick={() => {
                      resetList()
                      filter('all')
                      chooseEffect(undefined)
                      scope('')
                    }}
                  >
                    <span>{filterName}</span>
                    <X size={11} />
                  </button>
                )}
              </div>
              <Popover
                label="筛选与排序"
                title={page === 'mine' ? '筛选、排序与批量移动' : '按类型筛选、展开或收起分类'}
                active={!!filterName}
                trigger={<ListFilter size={16} />}
              >
                <label>
                  预设类型
                  <select
                    aria-label="预设类型"
                    value={kind}
                    onChange={(e) => {
                      resetList()
                      filter(e.target.value as Kind | 'all')
                      chooseEffect(undefined)
                    }}
                  >
                    <option value="all">全部预设</option>
                    <option value="color">色彩预设</option>
                    <option value="portrait">人像预设</option>
                    <option value="full">全效果预设</option>
                  </select>
                </label>
                {page === 'mine' && (
                  <>
                    <label>
                      分类
                      <select
                        aria-label="筛选预设分类"
                        value={folder}
                        onChange={(e) => {
                          resetList()
                          scope(e.target.value)
                        }}
                      >
                        <option value="">全部分类</option>
                        {[...shelf.folders, mainFolder].map((f) => (
                          <option key={f}>{f}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      组内排序
                      <select
                        aria-label="分类内排序"
                        value={shelf.order}
                        onChange={(e) => {
                          updateShelf({ ...shelf, order: e.target.value as Order })
                          if (list.current) list.current.scrollTop = 0
                        }}
                      >
                        {Object.entries(orders).map(([value, name]) => (
                          <option key={value} value={value}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <hr />
                    <button
                      onClick={() => open({ mode: 'move' })}
                      disabled={!items.length}
                      title="将当前结果中的多款预设移动到其他分类"
                    >
                      <FolderInput size={15} />
                      批量移动
                    </button>
                  </>
                )}
                <button
                  disabled={!sections.length}
                  onClick={() => fold(new Set(expanded ? sections.map(([name]) => name) : []))}
                >
                  {expanded ? <ChevronsDownUp size={15} /> : <ChevronsUpDown size={15} />}
                  {expanded ? '收起全部分类' : '展开全部分类'}
                </button>
                {count === 1 && (
                  <>
                    <hr />
                    <button onClick={onSelectAll} aria-label="全选可见照片">
                      <SquareCheck size={15} />
                      全选可见照片<span>Ctrl+A</span>
                    </button>
                  </>
                )}
              </Popover>
              <button aria-label="关闭搜索" title="清空筛选并关闭搜索" onClick={toggleSearch}>
                <X size={15} />
              </button>
            </div>
            <div className="lb-scopes" data-page={page} role="group" aria-label="快速筛选预设">
              {scopes
                .filter((scope) => scope !== '生态' || mine.some((i) => i.folder === '自然生态'))
                .map((scope) => (
                  <button
                    key={scope}
                    aria-pressed={quick === scope}
                    onClick={() => shortcut(scope)}
                    title={
                      scope === '全部'
                        ? '清空筛选'
                        : scope === '全效果'
                          ? '同时包含调色和人像的预设'
                          : scope === '生态'
                            ? '自然生态预设'
                            : '查看所有包含' + scope + '的预设'
                    }
                  >
                    {scope}
                  </button>
                ))}
            </div>
          </>
        )}
        {storageProblem && <p role="alert">无法保存分类和收藏，本次会话仍可使用。</p>}
        {notice && <p role="status">{notice}</p>}
      </div>
      <div
        className="lb-scroll"
        ref={list}
        onKeyDown={(e) => {
          if (!(e.target instanceof HTMLButtonElement) || !e.target.matches('.lb-name')) return
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
          const rows = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('.lb-name')]
          const next =
            e.key === 'Home'
              ? 0
              : e.key === 'End'
                ? rows.length - 1
                : rows.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : -1)
          e.preventDefault()
          e.stopPropagation()
          rows[next]?.focus()
        }}
      >
        {!pair && (
          <button
            className="lb-clear"
            disabled={!count || !onClearLook}
            title={
              onClearLook && count
                ? (batchMode ? '已选 ' + count + ' 张' : '当前照片') +
                  '返回应用预设前的编辑，保留原有手调和图层'
                : '本次没有可移除的预设'
            }
            onClick={() => {
              pick(undefined)
              adjust(undefined)
              onClearLook?.()
            }}
          >
            无效果
          </button>
        )}
        {sections.map(([group, entries]) => (
          <LookRows
            key={group}
            group={group}
            entries={entries}
            pack={() => open({ mode: 'pack', entries })}
            remove={(item) => open({ mode: 'item', item, remove: true })}
            collapsed={folded.has(group)}
            toggle={() => {
              const next = new Set(folded)
              if (next.has(group)) next.delete(group)
              else next.add(group)
              fold(next)
            }}
            settings={
              page === 'mine' && group !== mainFolder
                ? () => open({ mode: 'folder', folder: group })
                : undefined
            }
            moveHere={
              page === 'mine' && !entries.length && mine.length
                ? () => open({ mode: 'move', folder: group })
                : undefined
            }
            selected={current?.id}
            applied={activeKey}
            picks={picks}
            favorites={shelf.favorites}
            favorite={(item) => updateShelf(toggleFavorite(shelf, item.id))}
            choose={choose}
            details={details}
            manage={(item) => {
              if (!pair) select(item)
              open({ mode: 'item', item })
            }}
            combining={!!pair}
            count={count}
          />
        ))}
        {!sections.length && (
          <div className="lb-none">
            <Layers size={24} />
            <strong>{query || kind !== 'all' || folder || effect ? '没有匹配的预设' : '暂无预设'}</strong>
            {query || kind !== 'all' || folder || effect ? (
              <button onClick={clearFilters}>清空筛选</button>
            ) : (
              <p>{suggestions[page]}</p>
            )}
          </div>
        )}
      </div>
      {(active || pair) && (
        <div className="lb-apply">
          <div className="lb-current">
            {pair ? (
              <button
                className="lb-store-pair"
                disabled={!combined}
                onClick={() => {
                  if (!combined) return
                  add([{ preset: combined }])
                  say('组合已保存到本地')
                }}
              >
                <CopyPlus size={14} />
                保存组合
              </button>
            ) : (
              <strong title={active?.preset.name}>{active?.preset.name}</strong>
            )}
            {result && (
              <RecipeSummary preset={result} open={() => open({ mode: 'contents', preset: result })} />
            )}
            {!pair && changed && (
              <button
                type="button"
                className="lb-strength primary"
                disabled={!result || !count}
                title={result?.name + ' · ' + amount + '%'}
                onClick={(e) => {
                  if (e.detail <= 1) useLook()
                }}
              >
                应用强度
              </button>
            )}
          </div>
          {pair && (
            <div className="lb-pair">
              {parts.map((k) => {
                const label = k === 'portrait' ? '人像' : '色彩'
                return (
                  <div key={k} className={pair.active === k ? 'is-active' : ''}>
                    <button
                      aria-label={'选择组合' + label}
                      aria-pressed={pair.active === k}
                      onClick={() => {
                        mix({ ...pair, active: k })
                      }}
                    >
                      <small>{label}</small>
                      <span>{pair[k]?.preset.name ?? '选择预设'}</span>
                    </button>
                    {pair[k] && (
                      <button
                        aria-label={'移除组合' + label}
                        onClick={() => {
                          mix({ ...pair, active: k, [k]: undefined })
                        }}
                      >
                        <X size={12} />
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          )}
          {pair && !!pairRatio && (
            <label className="lb-pair-crop" title="只传递宽高比。目标照片保留自己的构图中心。">
              <input
                type="checkbox"
                aria-label="组合裁剪比例"
                checked={!!pair.withCrop}
                onChange={(e) => {
                  mix({ ...pair, withCrop: e.target.checked })
                }}
              />
              裁剪比例
              <small>
                {ratioLabel(pairRatio)} · {colorRatio(pair) ? '色彩预设' : '当前照片'}
              </small>
            </label>
          )}
          {result && <RequiredModels preset={result} open={openModels} />}
          {current ? (
            <Slider
              key={pair?.active ?? current.id}
              name={pair ? (pair.active === 'color' ? '色彩强度' : '人像强度') : '强度'}
              value={strength}
              reset={100}
              min={pair ? 0 : 1}
              onDrag={intensity}
              onCommit={intensity}
            />
          ) : (
            <p>选一款预设填入高亮位置</p>
          )}
          {pair && (
            <div className="lb-go">
              <button
                className="primary"
                disabled={!result || !count}
                title={result?.name}
                onClick={(e) => {
                  if (e.detail <= 1) useLook()
                }}
              >
                {batchMode ? '应用组合到 ' + count + ' 张' : '应用组合'}
              </button>
            </div>
          )}
          {pair && <p>全效果只替换高亮一侧。衣物随人像，智能选区随色彩。</p>}
        </div>
      )}
      {modal?.mode === 'contents' && (
        <PresetContents
          preset={modal.preset}
          existingLayers={photo?.edit.semantic?.layers.length ?? 0}
          count={count}
          models={openModels}
          close={exit}
          apply={(preset, batch) => {
            exit()
            useLook(batch, preset)
          }}
          save={(preset) => {
            const [saved] = add([{ preset }])
            say('已另存「' + saved.name + '」')
          }}
        />
      )}
      {modal?.mode === 'folder' && (
        <FolderDialog
          shelf={shelf}
          folder={modal.folder}
          close={exit}
          save={(next, name) => {
            const remaining = mine.filter((item) => item.folder === modal.folder).length
            updateShelf(next)
            exit()
            setPage('mine')
            say(
              name
                ? '已保存分类「' + name + '」'
                : remaining
                  ? remaining + ' 款预设已移至「未分类」'
                  : '已删除空分类',
            )
          }}
        />
      )}
      {modal?.mode === 'move' && (
        <MoveDialog
          shelf={shelf}
          presets={presets}
          items={modal.folder ? mine : items}
          destination={modal.folder}
          close={exit}
          save={(next, name, ids) => {
            updateShelf(next)
            afterEdit(ids[0])
            say(ids.length + ' 款预设已移至「' + name + '」')
          }}
        />
      )}
      {modal?.mode === 'item' && (
        <ItemDialog
          shelf={shelf}
          presets={presets}
          item={modal.item}
          confirmRemove={modal.remove}
          share={() => open({ mode: 'code', source: modal.item.preset })}
          close={exit}
          add={(entries) => {
            const [saved] = add(entries)
            say(
              saved.name === entries[0].preset.name
                ? '已保存到本地'
                : '同名预设已另存为「' + saved.name + '」',
            )
          }}
          save={(changes) => {
            if (!onReplace) throw Error('当前版本不支持修改预设')
            onReplace(changes.presets)
            updateShelf(changes.shelf)
            afterEdit(changes.id)
            say(changes.presets.length < presets.length ? '已删除预设' : '已更新预设')
          }}
        />
      )}
      {modal?.mode === 'code' && (
        <CodeDialog
          active={modal.source}
          close={exit}
          save={() => open({ mode: 'export', preset: modal.source })}
        />
      )}
      {modal?.mode === 'hub' && (
        <HubDialog
          kind="preset"
          initialCode={modal.initialCode}
          close={exit}
          localImport={
            <LocalPresetImport
              add={add}
              folder={folder}
              done={(message) => {
                exit()
                say(message)
              }}
              createFolder={() => open({ mode: 'folder' })}
            />
          }
          onPreset={(preset, code, category) => {
            const [added] = add([{ preset: { ...preset, hubCode: code }, folder: folder || category }])
            say('「' + added.name + '」已导入本地')
          }}
        />
      )}
      {modal?.mode === 'export' && (
        <PreviewExport
          preset={modal.preset}
          photo={photo}
          frames={frames}
          folder={active?.folder}
          close={exit}
          save={(preset) => {
            const file = presetFileName(preset)
            downloadPreset(serializePreset(preset), file)
            exit()
            say('已发起导出 · ' + file)
          }}
        />
      )}
      {modal?.mode === 'pack' && (
        <PackDialog
          items={modal.entries ?? items}
          selected={modal.entries ? undefined : active}
          photo={photo}
          frames={frames}
          close={exit}
          done={(n) => {
            exit()
            say('已发起导出 · ' + n + ' 款预设')
          }}
        />
      )}
      {modal?.mode === 'xmp' && (
        <XmpDialog
          preset={modal.preset}
          close={exit}
          done={(file) => {
            exit()
            say('已发起导出 · ' + file)
          }}
        />
      )}
    </div>
  )
}
