import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronsDownUp,
  ChevronsUpDown,
  Clock3,
  CopyPlus,
  Eye,
  FolderInput,
  Grid2X2,
  Heart,
  Layers,
  List,
  ListFilter,
  Search,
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
  recommended,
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
import { read, resize } from '../../engine/render'
import type { OpenModels } from '../models/ModelCenter'
import { Slider } from '../editor/Adjust'
import PresetFiles from '../editor/PresetFiles'
import { CodeDialog, FolderDialog, ItemDialog, PackDialog } from './LibraryDialogs'
import MoveDialog from './MoveDialog'
import Popover from './Popover'
import XmpDialog from './XmpDialog'
import LookTiles from './LookTiles'
import { RequiredModels } from './RequiredModels'
import { useLookPreview, type PreviewLook } from './useLookPreview'
import { PresetContents, RecipeSummary } from './PresetContents'
import type { LookApplication } from './choiceGroups'
import './lookBook.css'

type Props = {
  original: HTMLCanvasElement
  photo?: Photo
  presets: Preset[]
  onAdd: (preset: Preset) => void
  onReplace?: (presets: Preset[]) => void
  apply: (preset: LookApplication) => void
  onApplySelected?: (preset: LookApplication) => void
  save: () => void
  onSave?: () => void
  onDismiss?: () => void
  creative: boolean
  preview: PreviewLook
  previewing?: Preset | null
  count: number
  openModels?: OpenModels
}
type Modal =
  | { mode: 'contents'; preset: Preset }
  | { mode: 'pack'; entries?: Item[] }
  | { mode: 'code'; source?: Preset | Entry[] }
  | { mode: 'xmp'; preset: Preset }
  | { mode: 'folder'; folder?: string }
  | { mode: 'move'; folder?: string }
  | { mode: 'item'; item: Item }
type Pair = { active: Part; color?: Item; portrait?: Item; amounts: Record<Part, number>; withCrop?: boolean }
const scopes = ['全部', '全效果', '五官', '身形', '衣物', '生态'] as const
type Scope = (typeof scopes)[number]
const parts = ['color', 'portrait'] as const
const tabs = [
  ['recommended', '推荐'],
  ['mine', '我的'],
  ['favorites', '收藏'],
  ['recent', '最近'],
] as const
const suggestions = {
  recommended: '试试选择上方分类，或搜索场景与名称。',
  mine: '点「导入」添加模板，或点「保存预设」留住当前效果。',
  favorites: '点缩略图上的爱心，把常用预设放在这里。',
  recent: '这里会保留最近使用的 20 款预设。',
}
function load(presets: Preset[]) {
  try {
    return readShelf(localStorage.getItem(shelfKey), presets)
  } catch {
    return emptyShelf()
  }
}
function defaultFolded() {
  return new Set(
    recommended.map((p) => p.folder).filter((f) => f !== recommended[0].folder && f !== '婚礼跟拍'),
  )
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
  original,
  photo,
  presets,
  onAdd,
  onReplace,
  save,
  apply,
  onApplySelected,
  onDismiss,
  creative,
  preview,
  previewing,
  count,
  openModels,
}: Props) {
  const [shelf, update] = useState(() => load(presets))
  const [storageProblem, warn] = useState(false)
  const [page, go] = useState<Page>('recommended')
  const [query, search] = useState('')
  const [folder, scope] = useState('')
  const [kind, filter] = useState<Kind | 'all'>('all')
  const [effect, chooseEffect] = useState<Exclude<Scope, '全部' | '全效果'>>()
  const quick = effect ?? (kind === 'full' ? '全效果' : kind === 'all' ? '全部' : undefined)
  const [folded, fold] = useState(defaultFolded)
  const [selected, pick] = useState<string>()
  const [amount, adjust] = useState(100)
  const [pair, mix] = useState<Pair>()
  const [modal, show] = useState<Modal>()
  const [notice, say] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const reveal = useRef<string | undefined>(undefined)
  const previous = useRef(presets)
  const {
    active: previewHeld,
    show: showPreview,
    hover: hoverPreview,
    clear: clearPreview,
  } = useLookPreview(preview, previewing, photo?.id ?? original)
  const mine = useMemo(() => userItems(presets, shelf), [presets, shelf])
  const items = useMemo(() => {
    const filtered = visibleItems(page, mine, shelf, kind, query, folder)
    if (effect === '生态') return filtered.filter((item) => item.folder === '自然生态')
    return effect ? filtered.filter((item) => presetIncludes(item.preset).includes(effect)) : filtered
  }, [page, mine, shelf, kind, query, folder, effect])
  const active = items.find((i) => i.id === selected) ?? items[0]
  const current = pair ? pair[pair.active] : active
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
  const image = useMemo(() => read(resize(original, 216)), [original])
  const picks = pair ? parts.flatMap((k) => pair[k]?.id ?? []) : []
  const sections = useMemo(() => {
    const result = new Map<string, Item[]>()
    if (page === 'mine' && !query.trim() && kind === 'all' && !effect) {
      for (const f of folder ? [folder] : shelf.folders) result.set(f, [])
    }
    for (const item of items) {
      const name = page === 'recent' ? '最近使用' : page === 'favorites' ? '我的收藏' : item.folder
      if (!result.has(name)) result.set(name, [])
      result.get(name)!.push(item)
    }
    return [...result.entries()]
  }, [page, folder, shelf.folders, items, kind, query, effect])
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
    clearPreview()
    show(next)
  }
  function resetList() {
    clearPreview()
    fold(new Set())
    pick(undefined)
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
    if (scope === '全部' || scope === quick) {
      if (page === 'recommended') fold(defaultFolded())
    } else if (scope === '全效果') filter('full')
    else chooseEffect(scope)
  }
  function setPage(next: Page, id?: string) {
    clearFilters()
    if (next === 'recommended') fold(defaultFolded())
    go(next)
    pick(id)
  }
  function afterEdit(id?: string) {
    exit()
    mix(undefined)
    reveal.current = id
    setPage('mine', id)
    adjust(100)
  }
  function add(entries: Entry[]) {
    const next = addEntries(presets, shelf, entries)
    if (onReplace) onReplace(next.presets)
    else [...next.incoming].reverse().forEach((p) => onAdd(p))
    updateShelf(next.shelf)
    afterEdit(next.id)
    return next.incoming
  }
  function candidate(item: Item) {
    if (pair) return compose(setPart(pair, item), sourceRatio)
    return amount ? scaledPreset(item.preset, amount) : undefined
  }
  function hover(item?: Item) {
    hoverPreview(item && !modal ? () => candidate(item) : undefined, !!item && current?.id === item.id)
  }
  function select(item: Item) {
    clearPreview()
    pick(item.id)
    if (pair) mix(setPart(pair, item))
  }
  function useLook(item?: Item, batch = false, subset?: LookApplication) {
    if (item) select(item)
    else clearPreview()
    const preset = subset ?? (item ? candidate(item) : result)
    if (!preset) return
    const both = pair && item ? setPart(pair, item) : pair
    const ids = both
      ? parts.flatMap((k) => (both[k] && both.amounts[k] ? both[k].id : []))
      : (item ?? active)
        ? [(item ?? active).id]
        : []
    updateShelf(recordUsage(shelf, ids))
    if (batch && onApplySelected) onApplySelected(preset)
    else apply(preset)
  }
  function intensity(n: number, drag: boolean) {
    let next: Preset | undefined
    if (pair) {
      const values = { ...pair, amounts: { ...pair.amounts, [pair.active]: n } }
      mix(values)
      next = compose(values, sourceRatio)
    } else {
      adjust(n)
      if (active && n) next = scaledPreset(active.preset, n)
    }
    showPreview(next, drag)
  }
  return (
    <div className="lb-book">
      <div className="lb-tools">
        <PresetFiles
          heading={creative ? '创意配方' : '预设'}
          count={items.length}
          capture={save}
          active={share}
          add={add}
          folder={folder}
          code={(source) => open({ mode: 'code', source })}
          pack={() => open({ mode: 'pack' })}
          xmp={(preset) => open({ mode: 'xmp', preset })}
          canPack={items.length > 0}
          createFolder={() => open({ mode: 'folder' })}
          manage={!pair && active ? () => open({ mode: 'item', item: active }) : undefined}
          personal={active?.index !== undefined}
          clearPreview={clearPreview}
          onDismiss={onDismiss}
        />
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
        </div>
        <div className="lb-filters">
          <div className="lb-search">
            <Search size={14} />
            <input
              type="search"
              value={query}
              placeholder="搜索预设、效果或分类"
              aria-label="搜索预设"
              maxLength={50}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  if (query || filterName || effect) e.stopPropagation()
                  clearFilters()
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
            onOpen={clearPreview}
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
                      clearPreview()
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
          </Popover>
          <button
            onClick={() => updateShelf({ ...shelf, list: !shelf.list })}
            aria-label={shelf.list ? '缩略图视图' : '列表视图'}
            title={shelf.list ? '缩略图视图' : '列表视图'}
          >
            {shelf.list ? <Grid2X2 size={16} /> : <List size={17} />}
          </button>
        </div>
        <div className="lb-scopes" data-page={page} role="group" aria-label="快速筛选预设">
          {scopes
            .filter((scope) => scope !== '生态' || page === 'recommended')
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
        {storageProblem && <p role="alert">无法保存分类和收藏，本次会话仍可使用。</p>}
        {notice && <p role="status">{notice}</p>}
      </div>
      <div className="lb-scroll" ref={list}>
        {sections.map(([group, entries]) => (
          <LookTiles
            raw={!!photo?.raw}
            key={group}
            group={group}
            entries={entries}
            pack={() => open({ mode: 'pack', entries })}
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
            picks={picks}
            favorites={shelf.favorites}
            image={image}
            hover={hover}
            select={select}
            favorite={(item) => {
              clearPreview()
              updateShelf(toggleFavorite(shelf, item.id))
            }}
            apply={(item) => useLook(item)}
            manage={(item) => open({ mode: 'item', item })}
            list={shelf.list}
            creative={creative}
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
          <div className="lb-actions">
            <button
              className="lb-preview-toggle"
              type="button"
              aria-label={previewHeld ? '退出预设预览' : '预览当前预设'}
              aria-pressed={previewHeld}
              aria-keyshortcuts={previewHeld ? 'Escape' : undefined}
              disabled={!previewHeld && !result}
              title={
                previewHeld
                  ? '仅预览，尚未应用。按住空格查看原片，Esc 退出预览。'
                  : '预览所选预设，不修改照片'
              }
              onClick={() => (previewHeld ? clearPreview() : showPreview(result))}
            >
              {previewHeld ? (
                <>
                  正在预览 <X size={13} />
                </>
              ) : (
                <>
                  <Eye size={14} /> 预览
                </>
              )}
            </button>
            {!pair && <span>{previewHeld ? '空格看原片' : creative ? '双击批量应用' : '双击应用'}</span>}
            <button
              onClick={() => {
                clearPreview()
                mix(pair ? undefined : initialPair(active, amount))
              }}
              title="分别选择色彩和人像预设，独立设置强度"
              aria-pressed={!!pair}
            >
              <Layers size={14} />
              {pair ? '退出组合' : '组合预设'}
            </button>
            {pair && (
              <button
                disabled={!combined}
                onClick={() => {
                  if (combined) {
                    add([{ preset: combined }])
                    say('组合已加入「我的」')
                  }
                }}
              >
                <CopyPlus size={14} />
                保存组合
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
                        clearPreview()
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
                          clearPreview()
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
                  clearPreview()
                  mix({ ...pair, withCrop: e.target.checked })
                }}
              />
              裁剪比例
              <small>
                {ratioLabel(pairRatio)} · {colorRatio(pair) ? '色彩预设' : '当前照片'}
              </small>
            </label>
          )}
          {current ? (
            <Slider
              key={pair?.active ?? 'single'}
              name={pair ? (pair.active === 'color' ? '色彩强度' : '人像强度') : '强度'}
              value={strength}
              reset={100}
              onDrag={(n) => intensity(n, true)}
              onCommit={(n) => intensity(n, false)}
            />
          ) : (
            <p>选一款预设填入高亮位置</p>
          )}
          {result && (
            <RecipeSummary preset={result} open={() => open({ mode: 'contents', preset: result })} />
          )}
          {result && (
            <RequiredModels
              preset={result}
              open={
                openModels &&
                ((ids, feature) => {
                  clearPreview()
                  openModels(ids, feature)
                })
              }
            />
          )}
          <div className="lb-go">
            <button className="primary" disabled={!result} onClick={() => useLook()} title={result?.name}>
              <span>
                {creative
                  ? '应用配方到所选 ' + count + ' 张'
                  : count > 1 && onApplySelected
                    ? '仅应用当前照片'
                    : pair
                      ? '应用组合'
                      : '应用「' + active.preset.name + '」'}
              </span>
            </button>
            {!creative && count > 1 && onApplySelected && (
              <button
                disabled={!result}
                title="保留各张手动调整，可整批撤销"
                onClick={() => useLook(undefined, true)}
              >
                应用到 {count} 张
              </button>
            )}
          </div>
          {pair && <p>全效果只替换高亮一侧。人像侧含身形、衣物，智能选区跟随色彩。</p>}
          {creative && !pair && <p>批量套用时保留每张照片的手动调整。</p>}
        </div>
      )}
      {modal?.mode === 'contents' && (
        <PresetContents
          preset={modal.preset}
          existingLayers={photo?.edit.semantic?.layers.length ?? 0}
          count={count}
          creative={creative}
          models={openModels}
          canBatch={!!onApplySelected}
          close={exit}
          apply={(preset, batch) => {
            exit()
            useLook(undefined, batch, preset)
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
          share={() => open({ mode: 'code', source: modal.item.preset })}
          close={exit}
          add={(entries) => {
            const [saved] = add(entries)
            say(
              saved.name === entries[0].preset.name
                ? '已加入「我的」'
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
          folders={shelf.folders}
          close={exit}
          add={(entries) => {
            add(entries)
            say('已导入 ' + entries.length + ' 款预设至「我的」')
          }}
        />
      )}
      {modal?.mode === 'pack' && (
        <PackDialog
          items={modal.entries ?? items}
          selected={modal.entries ? undefined : active}
          share={(source) => open({ mode: 'code', source })}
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
