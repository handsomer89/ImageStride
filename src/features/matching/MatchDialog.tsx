import { ModelButton } from '../models/ModelHint'
import { tr } from '../../i18n/index'
import { toolList } from '../editor/toolLabels'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  ContactRound,
  LoaderCircle,
  Pause,
  ScanFace,
  ShieldCheck,
  X,
} from 'lucide-react'
import { sizeOf, type Edit, type Photo } from '../../core/model'
import { extractStyle, fieldGroups, type Field } from '../../engine/matching/style'
import {
  recommended,
  selectedCandidate,
  type Candidate,
  type Choice,
  type MatchRow,
} from '../../engine/matching/rank'
import { applyCandidate, referenceFor, scan, sourceFaces, type Source } from '../../engine/matching/session'
import { useModels, type OpenModels } from '../models/ModelCenter'
import Fields from './Fields'
import { ReviewRow, CheckPerson, SyncSummary, type SyncReport } from './Review'
import './matching.css'

export type MatchProps = {
  photos: Photo[]
  current: Photo
  selected: string[]
  sourceFace?: number | null
  gpu: boolean
  onApply: (edits: Map<string, Edit>, message: string) => void
  onSelect?: (ids: string[]) => void
  onClose: () => void
  openModels: OpenModels
}

const filters = ['全部', '推荐', '待核对', '未命中', '已选'] as const
type Filter = (typeof filters)[number]
const emptyRows = new Map<string, MatchRow>()
const emptyChoices = new Map<string, Choice>()
const emptyFields = new Set<Field>()
const pageLength = 48
type Mode = 'scan' | 'apply'

export default function MatchDialog({
  photos,
  current,
  selected,
  sourceFace,
  gpu,
  onApply,
  onSelect,
  onClose,
  openModels,
}: MatchProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const job = useRef<AbortController | null>(null)
  const { state, preferences } = useModels()
  const matcherReady = state.sface?.state === 'ready'
  const faceReady = state.face?.state === 'ready'
  const available = faceReady || !!current.edit.portrait?.landmarks.faces.length
  const all = useMemo(() => photos.filter((p) => p.id !== current.id), [photos, current.id])
  const chosen = useMemo(() => {
    const ids = new Set(selected)
    return all.filter((p) => ids.has(p.id))
  }, [all, selected])
  const [project, setProject] = useState(!chosen.length)
  const scope = project ? all : chosen
  const [source, setSource] = useState<Source>()
  const [retry, setRetry] = useState(0)
  const [index, selectSource] = useState(sourceFace ?? 0)
  const [personal, setPersonal] = useState(true)
  const [manual, setManual] = useState(preferences.match === 'manual')
  const hand = manual || !matcherReady
  const [protect, setProtect] = useState(true)
  const [excluded, setExcluded] = useState(emptyFields)
  const [rows, setRows] = useState(emptyRows)
  const [choices, setChoices] = useState(emptyChoices)
  const [filter, setFilter] = useState<Filter>('全部')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const [inspecting, inspect] = useState('')
  const [working, setWorking] = useState<Mode>()
  const [stopping, setStopping] = useState(false)
  const [progress, setProgress] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [notice, say] = useState('')
  const [report, setReport] = useState<SyncReport>()
  const [loadError, failed] = useState(false)
  const from = source?.candidates.find((c) => c.index === index)
  const { width, height } = sizeOf(current, false)
  const style = useMemo(
    () =>
      source && from
        ? extractStyle(current.edit, source.points, from.index, width / height, !personal)
        : undefined,
    [source, from, current.edit, width, height, personal],
  )
  const groups = useMemo(() => (style ? fieldGroups(style) : []), [style])
  const fields = new Set(groups.flatMap((g) => g.entries.map((e) => e.key).filter((k) => !excluded.has(k))))
  const pending = scope.length - rows.size
  const busy = !!working
  const locked = busy || confirm
  const ready = !!(source && from && available)
  const readyRows = useMemo(
    () =>
      scope.flatMap((photo) => {
        const row = rows.get(photo.id)
        if (!row) return []
        const choice = choices.get(row.id)
        return [{ row, choice, photo, picked: selectedCandidate(row, choice) }]
      }),
    [scope, rows, choices],
  )
  const targets = readyRows.filter((item) => item.picked)
  const groupsByFilter: Record<Filter, typeof readyRows> = {
    全部: readyRows,
    推荐: readyRows.filter((item) => item.row.verdict === 'likely'),
    待核对: readyRows.filter((item) => ['review', 'manual'].includes(item.row.verdict)),
    未命中: readyRows.filter((item) => ['none', 'different', 'failed'].includes(item.row.verdict)),
    已选: targets,
  }
  const visible = groupsByFilter[filter].filter((item) =>
    item.photo.name.toLowerCase().includes(query.trim().toLowerCase()),
  )
  const pages = Math.ceil(visible.length / pageLength)
  const activePage = Math.max(0, Math.min(page, pages - 1))
  const displayed = visible.slice(activePage * pageLength, (activePage + 1) * pageLength)
  useEffect(() => {
    if (list.current) list.current.scrollTop = 0
  }, [filter, query, activePage])
  const zoomable = visible.filter((item) => item.row.candidates.length)
  const zoomIndex = zoomable.findIndex((item) => item.photo.id === inspecting)
  const zoomed = zoomable[zoomIndex]

  function reset() {
    setPage(0)
    setRows(emptyRows)
    setChoices(emptyChoices)
    setFilter('全部')
    setQuery('')
    inspect('')
    setConfirm(false)
    say('')
    setProgress('')
  }
  function changeSource(id: number, data = source) {
    reset()
    selectSource(id)
    setPersonal(
      !!data && !!fieldGroups(extractStyle(current.edit, data.points, id, width / height, false)).length,
    )
    setExcluded(emptyFields)
  }

  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => {
      node.close()
      job.current?.abort()
      job.current = null
    }
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setSource(undefined)
    failed(false)
    job.current?.abort()
    reset()
    if (available)
      sourceFaces(current, gpu, signal)
        .then((data) => {
          if (signal.aborted) return
          setSource(data)
          const id = data.candidates.find((c) => c.index === sourceFace)?.index ?? data.candidates[0]?.index
          if (id !== undefined) changeSource(id, data)
        })
        .catch(() => {
          if (!signal.aborted) failed(true)
        })
    return () => controller.abort()
  }, [current, gpu, sourceFace, retry, available, matcherReady])

  function stop() {
    job.current?.abort()
    setStopping(true)
  }
  function cancel() {
    if (job.current) stop()
    else if (confirm) setConfirm(false)
    else onClose()
  }
  function start(mode: Mode) {
    const controller = new AbortController()
    job.current = controller
    setWorking(mode)
    setStopping(false)
    say('')
    return controller
  }
  function finish(controller: AbortController) {
    if (job.current !== controller) return
    job.current = null
    setWorking(undefined)
    setProgress('')
    setStopping(false)
  }

  async function run() {
    if (!source || !from || job.current || !scope.length) return
    const controller = start('scan')
    const { signal } = controller
    const work = pending > 0 ? new Map(rows) : new Map<string, MatchRow>()
    const picks = pending > 0 ? new Map(choices) : new Map<string, Choice>()
    if (!pending) reset()
    let reference: Float32Array | undefined
    let last = 0
    try {
      setProgress(hand ? '正在读取照片' : '正在分析样片人物')
      if (!hand) reference = await referenceFor(current, source, from, gpu, signal)
      for (const photo of scope) {
        signal.throwIfAborted()
        if (work.has(photo.id)) continue
        setProgress(work.size + 1 + ' / ' + scope.length + ' · ' + photo.name)
        let row: MatchRow
        try {
          row = await scan(photo, reference, from, gpu, signal)
        } catch {
          signal.throwIfAborted()
          row = { id: photo.id, candidates: [], verdict: 'failed', reason: '读取或定位失败' }
        }
        signal.throwIfAborted()
        work.set(photo.id, row)
        const auto = recommended(row)
        if (auto) picks.set(photo.id, auto)
        if (performance.now() - last > 90) {
          setRows(new Map(work))
          setChoices(new Map(picks))
          last = performance.now()
          await new Promise((resolve) => setTimeout(resolve, 0))
        }
      }
      if (!signal.aborted) {
        setRows(work)
        setChoices(picks)
      }
    } catch {
      if (!signal.aborted) say('样片特征提取失败，请改用手选或更换样片。')
      else say('已暂停。可以继续扫描，或先核对现有结果。')
    } finally {
      reference?.fill(0)
      finish(controller)
    }
  }

  function choose(row: MatchRow, c?: Candidate) {
    if (locked) return
    const next = new Map(choices)
    if (c && c.warning !== '超出裁剪') next.set(row.id, { index: c.index, manual: true })
    else next.delete(row.id)
    setChoices(next)
    say('')
  }

  function selectRecommended() {
    const next = new Map(choices)
    for (const { row } of readyRows) {
      const pick = recommended(row)
      if (pick && !next.has(row.id)) next.set(row.id, pick)
    }
    setChoices(next)
    say('')
  }

  async function apply() {
    if (!confirm || job.current || !style || !targets.length || !fields.size) return
    setConfirm(false)
    const controller = start('apply')
    const { signal } = controller
    const edits = new Map<string, Edit>()
    const details: SyncReport['details'] = []
    let partial = 0
    try {
      for (const [i, { photo, picked }] of targets.entries()) {
        signal.throwIfAborted()
        if (!picked) continue
        setProgress(i + 1 + ' / ' + targets.length + ' · ' + photo.name)
        try {
          const result = await applyCandidate(photo, picked, style, fields, protect, gpu, signal)
          if (result.edit) edits.set(photo.id, result.edit)
          if (result.edit && result.issues.size) partial++
          if (result.issues.size || !result.edit)
            details.push({
              id: photo.id,
              name: photo.name,
              partial: !!result.edit,
              reason: toolList([...result.issues]) || '参数相同',
            })
        } catch (error) {
          signal.throwIfAborted()
          const problem = error instanceof Error ? error.message : ''
          const reason = ['原片已变化', '人物定位不确定'].includes(problem) ? problem : '读取或计算失败'
          details.push({ id: photo.id, name: photo.name, partial: false, reason })
        }
      }
      signal.throwIfAborted()
      const skipped = targets.length - edits.size
      const message =
        tr('同人同步 {0} 张', edits.size) +
        (skipped ? tr(' · 跳过 {0} 张', skipped) : '') +
        (partial ? tr(' · 部分生效 {0} 张', partial) : '')
      if (edits.size) onApply(edits, message)
      if (details.length) setReport({ applied: edits.size, details })
      else onClose()
    } catch {
      say(signal.aborted ? '已取消，本次同步没有写入照片。' : '应用未完成，请检查项目状态。')
    } finally {
      finish(controller)
    }
  }

  const status = working
    ? progress
    : notice ||
      (confirm
        ? '每张照片只处理指定的人物。请确认头像和参数，可逐张撤销。'
        : rows.size
          ? (pending ? tr('还有 {0} 张未扫描。', pending) : '') +
            (hand ? tr('点击头像指定每张照片中的人物。') : tr('分数为余弦相似度，可能认错人。点头像可改选。'))
          : '仅在本机计算。本次匹配不保存人脸特征，也不会上传照片。')
  return (
    <dialog
      className="mt-dialog"
      ref={dialog}
      aria-label={tr('跨照片人物匹配')}
      onKeyDown={(e) => e.stopPropagation()}
      onKeyUp={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault()
        cancel()
      }}
    >
      <header>
        <ContactRound size={19} />
        <strong>{tr('跨照片人物匹配')}</strong>
        <span>
          <ShieldCheck size={14} />
          {tr('本机处理 · 不保存人脸特征')}
        </span>
        <button type="button" aria-label={tr('关闭人物匹配')} onClick={cancel}>
          <X size={18} />
        </button>
      </header>
      <div className="mt-work">
        <div className="mt-side">
          <fieldset disabled={locked}>
            <h3>{tr('样片人物')}</h3>
            <div className="mt-source">
              {from ? <img alt={tr('当前样片人物')} src={from.avatar} /> : <ScanFace size={34} />}
              <div>
                <strong title={current.name}>{current.name}</strong>
                {from ? (
                  <span>
                    {tr('人物')} {from.index + 1}
                    {from.warning ? ' · ' + tr(from.warning) : ''}
                  </span>
                ) : (
                  <span>
                    {!available
                      ? tr('需要面部精修模型')
                      : loadError
                        ? tr('读取或定位失败')
                        : source
                          ? tr('未检出人脸')
                          : tr('正在定位…')}
                  </span>
                )}
                {loadError && <button onClick={() => setRetry((v) => v + 1)}>{tr('重试')}</button>}
                {!available && <button onClick={() => openModels(['face', 'sface'])}>{tr('安装人像模型')}</button>}
              </div>
            </div>
            {source && source.candidates.length > 1 && (
              <div className="mt-faces">
                {source.candidates.map((c) => (
                  <button
                    key={c.index}
                    type="button"
                    aria-label={tr('样片人物 {0}', (c.index + 1))}
                    aria-pressed={c.index === index}
                    onClick={() => {
                      if (index !== c.index) changeSource(c.index)
                    }}
                  >
                    <img alt="" src={c.avatar} />
                    {c.index === index && <Check size={12} />}
                  </button>
                ))}
              </div>
            )}
            <div className="mt-rule" />
            <h3>
              {tr('同步参数')} <small>{tr('{0} 项', fields.size)}</small>
            </h3>
            <label className="mt-tick">
              <input
                type="checkbox"
                checked={!personal}
                onChange={(e) => {
                  setPersonal(!e.target.checked)
                  setExcluded(emptyFields)
                  say('')
                }}
              />
              {tr('包含「所有人」调整')}
            </label>
            {style && (
              <Fields
                groups={groups}
                excluded={excluded}
                onChange={(s) => {
                  setExcluded(s)
                  say('')
                }}
              />
            )}
          </fieldset>
          <label
            className="mt-tick mt-protect"
            title={tr('保护已有的单人设置（包括此前同人同步的结果）和手调的全局参数。取消勾选可覆盖所选项目。')}
          >
            <input
              type="checkbox"
              disabled={locked}
              checked={protect}
              onChange={(e) => {
                setProtect(e.target.checked)
                say('')
              }}
            />
            {tr('保留目标照片手动调整')}
          </label>
        </div>
        <div className="mt-main">
          <div className="mt-tools">
            <div className="mt-tabs">
              <button
                type="button"
                aria-label={tr('选中照片')}
                disabled={locked || !chosen.length}
                aria-pressed={!project}
                onClick={() => {
                  if (project) {
                    setProject(false)
                    reset()
                  }
                }}
              >
                {tr('选中照片')} <small>{chosen.length}</small>
              </button>
              <button
                type="button"
                aria-label={tr('整个项目')}
                disabled={locked}
                aria-pressed={project}
                onClick={() => {
                  if (!project) {
                    setProject(true)
                    reset()
                  }
                }}
              >
                {tr('整个项目')} <small>{all.length}</small>
              </button>
            </div>
            {matcherReady ? (
              <label className="mt-tick">
                <input
                  type="checkbox"
                  checked={manual}
                  disabled={locked}
                  onChange={(e) => {
                    setManual(e.target.checked)
                    reset()
                  }}
                />
                {tr('只手选')}
              </label>
            ) : (
              <button className="mt-link" disabled={locked} onClick={() => openModels(['face', 'sface'])}>
                {tr('安装人物匹配')}
              </button>
            )}
            {working === 'scan' ? (
              <button type="button" className="mt-start" disabled={stopping} onClick={stop}>
                <Pause size={14} />
                {stopping ? tr('暂停中…') : tr('暂停')}
              </button>
            ) : (
              <ModelButton
                requires={!locked && !available ? ['face'] : undefined}
                type="button"
                className="mt-start"
                disabled={locked || !ready || !scope.length}
                onClick={run}
              >
                <ScanFace size={15} />
                {rows.size ? (pending ? tr('继续匹配') : tr('重新匹配')) : hand ? tr('载入头像') : tr('开始匹配')}
              </ModelButton>
            )}
          </div>
          {!!rows.size ? (
            <div className="mt-filters">
              {filters.map((f) => (
                <button
                  aria-pressed={filter === f}
                  disabled={confirm}
                  key={f}
                  type="button"
                  onClick={() => {
                    setPage(0)
                    setFilter(f)
                  }}
                >
                  {tr(f)}
                  <small>{groupsByFilter[f].length}</small>
                </button>
              ))}
              <input
                type="search"
                aria-label={tr('搜索目标文件名')}
                value={query}
                disabled={confirm}
                placeholder={tr('搜索文件名')}
                onChange={(e) => {
                  setPage(0)
                  setQuery(e.target.value)
                }}
              />
            </div>
          ) : (
            <div className="mt-info">
              {matcherReady && !hand
                ? tr('仅预选相似度达到 0.640 且明显领先的人脸。多人相似或定位不稳时，请手动核对。')
                : tr('手选模式只定位人脸，不计算相似度。逐张点击头像指定目标人物。')}
            </div>
          )}
          <div className="mt-list" ref={list}>
            {!rows.size ? (
              <div className="mt-empty">
                <div className="mt-contact">
                  {scope.slice(0, 12).map((photo) => (
                    <img key={photo.id} src={photo.thumb} alt="" title={photo.name} />
                  ))}
                </div>
                <strong>
                  {!scope.length
                    ? tr('请先添加其他照片')
                    : busy
                      ? tr('正在本机处理…')
                      : !ready
                        ? tr('请先选择含清晰人脸的样片')
                        : hand
                          ? tr('载入照片后逐张指定人物')
                          : tr('查找其他照片中的同一人')}
                </strong>
                <p>{scope.length ? tr('范围内共 {0} 张，当前样片不会被修改。', scope.length) : ''}</p>
              </div>
            ) : !visible.length ? (
              <div className="mt-empty">{tr('没有符合条件的照片')}</div>
            ) : (
              <fieldset disabled={locked}>
                {displayed.map((item) => (
                  <ReviewRow
                    key={item.photo.id}
                    {...item}
                    inspect={() => inspect(item.photo.id)}
                    pick={(c) => choose(item.row, c)}
                  />
                ))}
              </fieldset>
            )}
          </div>
          <div className="mt-controls">
            <span>
              {tr('已选')} <b>{targets.length}</b> / {tr('{0} 张', scope.length)}
            </span>
            {pages > 1 && (
              <div className="mt-pages">
                <button
                  type="button"
                  aria-label={tr('上一页')}
                  disabled={!activePage}
                  onClick={() => setPage(activePage - 1)}
                >
                  <ChevronLeft size={14} />
                </button>
                <small>
                  {activePage + 1} / {pages}
                </small>
                <button
                  type="button"
                  aria-label={tr('下一页')}
                  disabled={activePage + 1 >= pages}
                  onClick={() => setPage(activePage + 1)}
                >
                  <ChevronRight size={14} />
                </button>
              </div>
            )}
            {!hand && (
              <button
                type="button"
                disabled={locked || !groupsByFilter['推荐'].length}
                onClick={selectRecommended}
              >
                {tr('勾选推荐')}
              </button>
            )}
            <button
              type="button"
              disabled={locked || !targets.length}
              onClick={() => {
                setChoices(emptyChoices)
                say('')
              }}
            >
              {tr('清空')}
            </button>
            {onSelect && (
              <button
                type="button"
                disabled={locked || !targets.length}
                title={tr('保留样片，选中已勾选的目标照片，不改参数')}
                onClick={() => {
                  onSelect(targets.map((t) => t.photo.id))
                  onClose()
                }}
              >
                {tr('在胶片条选中')}
                <ArrowRight size={13} />
              </button>
            )}
          </div>
        </div>
      </div>
      <footer>
        <div role="status">
          {busy && <LoaderCircle size={15} />}
          <span>{tr(status)}</span>
        </div>
        {working === 'apply' ? (
          <button className="primary" disabled={stopping} onClick={stop}>
            {stopping ? tr('正在取消…') : tr('取消同步')}
          </button>
        ) : (
          <>
            <button disabled={busy} className="mt-close" onClick={cancel}>
              {confirm ? tr('返回核对') : tr('取消')}
            </button>
            {confirm ? (
              <button type="button" className="primary" onClick={apply}>
                {tr('确认同步')}
              </button>
            ) : (
              <button
                type="button"
                className="primary"
                disabled={busy || !targets.length || !fields.size}
                onClick={() => {
                  say('')
                  setFilter('已选')
                  setQuery('')
                  setPage(0)
                  setConfirm(true)
                }}
              >
                {tr('同步至 {0} 张', targets.length)}
              </button>
            )}
          </>
        )}
      </footer>
      {report && (
        <SyncSummary report={report} close={report.applied ? onClose : () => setReport(undefined)} />
      )}
      {zoomed && (
        <CheckPerson
          {...zoomed}
          source={from!}
          close={() => inspect('')}
          prev={zoomIndex > 0 ? () => inspect(zoomable[zoomIndex - 1].photo.id) : undefined}
          next={zoomIndex + 1 < zoomable.length ? () => inspect(zoomable[zoomIndex + 1].photo.id) : undefined}
          pick={(c) => choose(zoomed.row, c)}
        />
      )}
    </dialog>
  )
}
