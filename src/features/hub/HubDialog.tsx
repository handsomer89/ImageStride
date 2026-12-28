import { tr, locale } from '../../i18n/index'
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  Check,
  Copy,
  ExternalLink,
  FileUp,
  Github,
  LibraryBig,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  Search,
  X,
} from 'lucide-react'
import {
  fetchPreset,
  fetchWorkflow,
  hubCode,
  openHub,
  parseHubCode,
  type HubEntry,
  type HubKind,
} from '../../core/hub'
import { hubStats } from '../../core/hubSources'
import type { Preset } from '../../core/model'
import type { PresetPreview } from '../../core/presets/preview'
import type { Workflow } from '../../engine/generation/workflow'
import type { ModelId } from '../../platform/modelTypes'
import { PreviewPair } from '../presets/PreviewPair'
import { HubFeedback, rankEntries, useHubFeedback, type Order } from './HubFeedback'
import { HubList, type HubListHandle } from './HubList'
import { defaultSource, isOfficialSource, useHubDirectory } from './useHubDirectory'
import { useHubAsset, useHubPages, useHubRank } from './useHubPages'
import './hub.css'

type Props = {
  kind: HubKind
  initialCode?: string
  localImport?: ReactNode
  close: () => void
  onPreset?: (preset: Preset, code: string, folder: string) => void
  onWorkflow?: (workflow: Workflow, code: string, preview?: PresetPreview) => void
  onModel?: (id: ModelId) => void
}
const names = { preset: '预设', workflow: '工作流', model: '模型' }
const hints = {
  workflow: '导入后可检查提示词和参数，不会自动生成。',
  model: '在模型管理中核对文件和大小，确认后再下载。',
}
const message = (e: unknown) => (e instanceof Error ? e.message : '操作失败，请稍后重试。')

function latestVersions(entries: HubEntry[]) {
  const latest = new Map<string, HubEntry>()
  for (const entry of entries) {
    const current = latest.get(entry.id)
    if (!current || current.version < entry.version) latest.set(entry.id, entry)
  }
  return [...latest.values()]
}

export function ShareCode({ code }: { code: string }) {
  const field = useRef<HTMLInputElement>(null)
  const [copyResult, setResult] = useState<{ code: string; ok: boolean }>()
  const copied = copyResult?.code === code ? copyResult.ok : undefined
  async function copy() {
    const input = field.current!
    input.focus()
    input.select()
    // Electron can deny clipboard permissions while allowing a selection copy.
    let ok = false
    try {
      ok = document.execCommand('copy')
    } catch {}
    if (!ok)
      try {
        await navigator.clipboard.writeText(code)
        ok = true
      } catch {}
    setResult({ code, ok })
  }
  return (
    <div className="hub-code">
      <input
        ref={field}
        readOnly
        aria-label={tr('共享口令')}
        value={code}
        title={code}
        onFocus={(e) => e.currentTarget.select()}
      />
      <button onClick={copy} aria-live="polite">
        {copied ? <Check size={14} /> : <Copy size={14} />}
        {copied ? tr('已复制') : copied === false ? tr('请按 Ctrl+C') : tr('复制口令')}
      </button>
    </div>
  )
}

export default function HubDialog(props: Props) {
  return <HubBrowser key={props.kind} {...props} />
}

function HubBrowser({ kind, initialCode = '', localImport, close, onPreset, onWorkflow, onModel }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HubListHandle>(null)
  const [query, setQuery] = useState(initialCode)
  const [category, setCategory] = useState('')
  const [tags, setTags] = useState<string[]>([])
  const [tagSource, setTagSource] = useState<string>()
  const [order, setOrder] = useState<Order>('default')
  const [selected, select] = useState('')
  const [saving, setBusy] = useState(false)
  const [error, warn] = useState('')
  const [linkError, warnLink] = useState('')
  const term = query.trim()
  const target = useMemo(() => parseHubCode(term), [term])
  // A four-part code uses the preferred official mirror. Third-party codes
  // always address their own source without changing the saved preference.
  const pinned = target?.kind === kind ? (target.source ?? 'official') : tagSource
  const directory = useHubDirectory(kind, pinned)
  const { catalog, source, failure, loading } = directory
  // GitHub serves static files only. Detach the previous source's feedback
  // as soon as switching starts, including any pending vote or list request.
  const ranked = kind !== 'model' && !!source && source !== 'official' && !directory.switching
  const busy = saving || directory.switching

  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    search.current?.focus()
    search.current?.select()
    return () => node.close()
  }, [])
  const paging = catalog?.paging
  const invalid = !target && /^IS\d+(?:\b|\.)/i.test(term)
  const sorting = ranked && order !== 'default' && !target && !invalid
  const mirror = directory.sources.find((s) => s.id === source)
  const remoteRank = sorting && !!paging && !!mirror?.stats
  const filtered = !!(term || category || tags.length)
  const lookup = !invalid && (!target || target.kind === kind) && (filtered || (sorting && !remoteRank))
  const pages = useHubPages(catalog, lookup)
  const entries = useMemo(
    () => pages.rows.filter((e) => e.kind === kind && (e.source ?? 'official') === source),
    [pages.rows, kind, source],
  )
  const latest = useMemo(
    () => (paging && !pages.detail ? entries : latestVersions(entries)),
    [paging, pages.detail, entries],
  )
  const categories = paging?.categories ?? [...new Set(latest.map((entry) => entry.category))]
  const matching = useMemo(() => {
    // A shared code pins an exact version, even when a newer one is available.
    if (target)
      return entries.filter(
        (e) => e.kind === target.kind && e.id === target.id && e.version === target.version,
      )
    if (invalid) return []
    const words = term
      .toLowerCase()
      .split(/[\s,，、#＃]+/)
      .filter(Boolean)
    if (!category && !tags.length && !words.length) return latest
    return latest.filter((e) => {
      if (category && category !== e.category) return false
      if (!tags.every((tag) => e.tags.includes(tag))) return false
      if (!words.length) return true
      const text = [e.title, e.category, e.author, e.description, e.id, ...e.tags].join(' ').toLowerCase()
      return words.every((word) => text.includes(word))
    })
  }, [target, entries, latest, category, invalid, tags, term])
  const ranking = useHubRank(remoteRank ? paging : undefined, order, filtered ? matching : undefined)
  const keys = useMemo(() => {
    if (sorting) return
    const size = paging?.pageSize ?? 24
    const index = Math.max(
      0,
      matching.findIndex((e) => e.id === selected),
    )
    const start = index - (index % size)
    return matching.slice(start, start + size).map((e) => e.id + '.' + e.version)
  }, [paging, sorting, matching, selected])
  const feedback = useHubFeedback(kind, ranked && matching.length ? source : undefined, keys, ranking)
  const results = useMemo(
    () => ranking?.rows ?? rankEntries(matching, order, feedback.stats),
    [ranking?.rows, matching, order, feedback.stats],
  )
  const entry = results.find((e) => e.id === selected) ?? results[0]
  const code = entry && hubCode(entry)
  const preview = useHubAsset(
    entry,
    ranking ? undefined : pages.detail,
    directory.switching || (sorting && !feedback.stats && !feedback.error && !selected),
  )
  function clearTags() {
    if (tagSource && tagSource !== directory.preferred) select('')
    setTags([])
    setTagSource(undefined)
  }
  function filter(text: string, group: string) {
    const address = parseHubCode(text.trim())
    setQuery(text)
    setCategory(address ? '' : group)
    if (address) {
      setOrder('default')
      clearTags()
    }
    select('')
    warn('')
    list.current?.reset()
  }
  function toggleTag(tag: string) {
    // Browse related items at the code's source, never at a different default.
    if (target) {
      setTagSource(source)
      setQuery('')
    } else select(entry.id)
    const next = tags.includes(tag) ? tags.filter((item) => item !== tag) : [...tags, tag]
    if (next.length) setTags(next)
    else clearTags()
    warn('')
  }
  async function changeSource(id: string) {
    if (!(await directory.change(id))) return
    setOrder('default')
    if (isOfficialSource(source) && isOfficialSource(id)) {
      // Switching mirrors must not replace a pinned version with the latest.
      setTagSource(undefined)
      if (entry) {
        select(entry.id)
        if (paging && !filtered && !catalog.entries.some((row) => row.id === entry.id)) setQuery(code)
      }
      warn('')
      return
    }
    clearTags()
    filter('', '')
  }
  function move(e: KeyboardEvent) {
    e.stopPropagation()
    if (e.nativeEvent.isComposing) return
    const fromSearch = e.target === search.current
    // A native search field normally consumes Escape to clear its text.
    // The outer editor and any open template picker must stay in place.
    if (fromSearch && e.key === 'Escape') {
      e.preventDefault()
      if (!e.repeat) close()
      return
    }
    if (!entry || busy || !fromSearch || e.key !== 'ArrowDown') return
    e.preventDefault()
    list.current?.focus()
  }
  async function accept() {
    const asset = preview.asset
    if (!source || !entry || !asset || busy || loading) return
    setBusy(true)
    warn('')
    try {
      const item = await asset.resolve()
      if (!dialog.current?.open) return
      if (kind === 'preset' && onPreset) {
        const [preset] = await Promise.all([fetchPreset(item), asset.downloadPreview(item)])
        if (!dialog.current?.open) return
        const data = asset.pair && !preset.preview ? { ...preset, preview: asset.pair } : preset
        await onPreset(data, code, item.category)
      } else if (kind === 'workflow' && onWorkflow) {
        const [workflow] = await Promise.all([fetchWorkflow(item), asset.downloadPreview(item)])
        if (!dialog.current?.open) return
        await onWorkflow(workflow, code, asset.pair)
      } else if (kind === 'model' && onModel && entry.modelId) onModel(entry.modelId)
      else throw Error('当前版本无法导入这项资源。')
      if (ranked) {
        // The service deduplicates by installation, source, item and version.
        // A stats outage must never block or undo a successful local save.
        void hubStats({
          kind,
          source,
          id: entry.id,
          version: entry.version,
          action: 'download',
          value: true,
        }).catch(() => {})
      }
      close()
    } catch (e) {
      if (dialog.current?.open) warn(message(e))
    } finally {
      if (dialog.current?.open) setBusy(false)
    }
  }

  const library = tr('{0}共享库', tr(names[kind]))
  const importing = kind !== 'model'
  const title = importing ? tr(kind === 'preset' ? '导入预设' : '导入工作流') : library
  function emptyState() {
    if (target && target.kind !== kind)
      return tr('这是{0}口令，请在{0}共享库中打开。', tr(names[target.kind]))
    if (invalid) return '口令格式有误，请粘贴完整的 IS2 共享口令。'
    if (directory.missing) return '未添加此共享库来源，请先在设置中添加对应来源。'
    if (loading) return '正在读取共享库…'
    if (!catalog)
      return localImport
        ? tr('点击右上角「从文件导入」即可离线导入{0}。', tr(names[kind]))
        : '暂时无法读取共享库，请稍后刷新。'
    if (pages.searchPending) return '正在检索共享库…'
    if (pages.searchError) return tr('无法读取检索表。') + tr(pages.searchError)
    if (ranking?.pending) return '正在读取排行…'
    if (ranking?.error) return tr('无法读取排行。') + tr(ranking.error)
    if (target) return '目录中没有口令指定的版本，请核对口令或刷新目录。'
    return term || category || tags.length ? tr('没有符合条件的{0}', tr(names[kind])) : tr('共享库暂时没有{0}', tr(names[kind]))
  }
  function visit() {
    try {
      openHub()
    } catch (e) {
      warnLink(message(e))
    }
  }
  const warning =
    directory.sourceError ||
    linkError ||
    (failure ? (catalog ? tr('刷新失败，仍显示上次的目录。') : '') + tr(failure) : catalog?.warning)
  const repository = (
    <button className="hub-link" onClick={visit} title={tr('前往 ImageStride Hub 查看资源或通过 PR 投稿')}>
      <Github size={15} /> {tr('GitHub 投稿')} <ExternalLink size={12} />
    </button>
  )
  return createPortal(
    <dialog
      ref={dialog}
      aria-label={title}
      className="hub-dialog"
      data-kind={kind}
      onCancel={(e) => {
        e.preventDefault()
        e.stopPropagation()
        close()
      }}
      onKeyDown={move}
      onKeyUp={(e) => e.stopPropagation()}
      onPaste={(e) => {
        e.stopPropagation()
        const text = e.clipboardData.getData('text/plain').trim()
        if (busy || !parseHubCode(text)) return
        if (e.target === search.current) {
          search.current?.select()
          return
        }
        e.preventDefault()
        filter(text, '')
        search.current?.focus()
      }}
    >
      <header>
        {importing ? <FileUp size={18} /> : <LibraryBig size={18} />}
        <strong>{title}</strong>
        {localImport && (
          <div className="hub-local" inert={busy}>
            {localImport}
          </div>
        )}
        {!importing && repository}
        <button aria-label={tr('关闭共享库')} onClick={close}>
          <X size={18} />
        </button>
      </header>
      {importing && (
        <div className="hub-source">
          <LibraryBig size={15} /> <strong>{library}</strong>
          <select
            aria-label={tr('共享库来源')}
            disabled={busy || !directory.sources.length}
            value={directory.selected ?? ''}
            title={directory.sources.find((s) => s.id === source)?.url}
            onChange={(e) => changeSource(e.target.value)}
          >
            {!directory.sources.length && (
              <option value="">{directory.sourceError ? tr('来源不可用') : tr('读取来源…')}</option>
            )}
            {directory.missing && (
              <option value={directory.selected} disabled>
                {tr('未添加的来源')}
              </option>
            )}
            {directory.sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          {pinned && source && source !== directory.preferred && <small>{tr('口令指定')}</small>}
          {directory.preferred && (directory.preferred !== defaultSource || source !== defaultSource) && (
            <button className="hub-reset" disabled={busy} onClick={() => changeSource(defaultSource)}>
              <RotateCcw size={13} />
              {tr('恢复默认')}
            </button>
          )}
          {repository}
        </div>
      )}
      <div className="hub-tools">
        <div className="hub-search">
          <Search size={15} />
          {tags.length > 0 && (
            <button
              className="hub-tag-filter"
              aria-label={tr('清除标签筛选')}
              title={tr('{0} · 点击清除标签筛选', tags.join(locale() === 'zh-CN' ? '、' : ', '))}
              disabled={busy}
              onClick={() => {
                clearTags()
                warn('')
                search.current?.focus()
              }}
            >
              <span>{tags.length === 1 ? tags[0] : tr('{0} 个标签', tags.length)}</span>
              <X size={12} />
            </button>
          )}
          <input
            type="search"
            ref={search}
            placeholder={tr('搜索名称、作者、#标签，或粘贴 IS2 口令')}
            aria-label={tr('搜索共享库')}
            title={tr('用空格、逗号、顿号或 # 分隔关键词')}
            value={query}
            maxLength={256}
            spellCheck={false}
            disabled={busy}
            onChange={(e) => filter(e.target.value, category)}
          />
          {query && (
            <button
              aria-label={tr('清除搜索')}
              disabled={busy}
              onClick={() => {
                filter('', category)
                search.current?.focus()
              }}
            >
              <X size={14} />
            </button>
          )}
        </div>
        <select
          aria-label={tr('资源分类')}
          value={category}
          disabled={busy || !!target}
          onChange={(e) => filter(query, e.target.value)}
        >
          <option value="">{tr('全部分类')}</option>
          {categories.map((name) => (
            <option value={name} key={name}>
              {name}
            </option>
          ))}
        </select>
        <span role="status">
          {tr(loading ? '读取中' : !catalog ? '目录不可用' : failure || catalog.cached ? '本地缓存' : '最新目录')}
        </span>
        <button
          disabled={busy || !!loading}
          onClick={() => {
            warn('')
            warnLink('')
            directory.refresh()
            if (ranked && catalog && !feedback.pending) feedback.refresh()
          }}
        >
          <RefreshCw size={14} className={loading ? 'hub-spin' : ''} /> {tr('刷新')}
        </button>
      </div>
      {warning && (
        <p className="hub-warning" role="alert">
          {tr(warning)}
        </p>
      )}
      {entry ? (
        <>
          <div className="hub-body">
            <div className="hub-results">
              <div className="hub-list-head">
                <small>{tr('共 {0} 项', ranking?.total ?? pages.total ?? results.length)}</small>
                {ranked && (
                  <select
                    aria-label={tr('共享库排序')}
                    disabled={busy || (!feedback.stats && order === 'default') || !!target}
                    value={target ? 'default' : order}
                    onChange={(e) => {
                      setOrder(e.target.value as Order)
                      select('')
                      warn('')
                      list.current?.reset()
                    }}
                  >
                    <option value="default">{tr('默认顺序')}</option>
                    <option value="downloads">{tr('下载最多')}</option>
                    <option value="likes">{tr('点赞最多')}</option>
                    <option value="rating">{tr('评分最高')}</option>
                  </select>
                )}
              </div>
              <HubList
                ref={list}
                rows={results}
                entry={entry}
                pages={ranking ?? pages}
                stats={feedback.stats}
                order={order}
                disabled={busy}
                choose={(row) => {
                  select(row.id)
                  warn('')
                }}
                back={() => search.current?.focus()}
              />
            </div>
            <section className="hub-detail" key={code} aria-label={tr('资源详情')}>
              <div className="hub-heading">
                <div className="hub-title">
                  <strong>{entry.title}</strong>
                  <small>v{entry.version}</small>
                </div>
                <div className="hub-meta">
                  {entry.category} · {entry.author}
                </div>
              </div>
              {preview.waiting ? (
                <div className="hub-wait" role="status">
                  <LoaderCircle size={16} className="hub-spin" />
                  {tr('正在读取预览图')}
                </div>
              ) : (
                <PreviewPair preview={preview.asset?.pair} label={entry.title} />
              )}
              {preview.error && (
                <p className="hub-warning" role="status">
                  {tr('预览图不可用。')}{tr(preview.error)}
                  <button onClick={preview.retry} disabled={busy}>
                    {tr('重试预览')}
                  </button>
                </p>
              )}
              {ranked && (
                <HubFeedback
                  entry={entry}
                  feedback={feedback}
                  disabled={busy || !!loading}
                  keepSelected={() => select(entry.id)}
                />
              )}
              <p>{entry.description}</p>
              {!!entry.tags.length && (
                <div className="hub-tags" role="group" aria-label={tr('标签筛选')}>
                  {[...new Set(entry.tags)].map((tag) => (
                    <button
                      key={tag}
                      aria-pressed={tags.includes(tag)}
                      title={tr(tags.includes(tag) ? '取消筛选「{0}」' : '按「{0}」筛选', tag)}
                      disabled={busy}
                      onClick={() => toggleTag(tag)}
                    >
                      {tag}
                    </button>
                  ))}
                </div>
              )}
            </section>
          </div>
          {error && (
            <p className="hub-warning" role="alert">
              {tr(error)}
            </p>
          )}
          <footer>
            <ShareCode key={code} code={code} />
            {kind !== 'preset' && <small>{tr(hints[kind])}</small>}
            <button className="primary" disabled={busy || !!loading} onClick={accept}>
              {saving ? tr('正在校验…') : importing ? tr('下载到本地') : tr('前往模型管理')}
            </button>
          </footer>
        </>
      ) : (
        <div className="hub-empty">
          <p role="status">{tr(emptyState())}</p>
          {pages.searchError && <button onClick={pages.retry}>{tr('重试检索')}</button>}
          {ranking?.error && <button onClick={ranking.retry}>{tr('重试排行')}</button>}
          {sorting && <button onClick={() => setOrder('default')}>{tr('返回默认顺序')}</button>}
          {filtered && (
            <button
              onClick={() => {
                clearTags()
                setOrder('default')
                filter('', '')
              }}
            >
              {tr('清除筛选')}
            </button>
          )}
        </div>
      )}
    </dialog>,
    document.body,
  )
}
