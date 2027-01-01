import { tr } from '../../i18n/index'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronRight, Heart, ScanFace, ScanSearch, Settings2, X } from 'lucide-react'
import { sizeOf, type Photo } from '../../core/model'
import { measure, recommend, type Measurement } from '../../engine/culling'
import { portraitEdge } from '../../engine/analysisSize'
import { sourceFor, read } from '../../engine/render'
import { hardwareEnabled } from '../../engine/pipeline'
import { analyze } from '../../engine/portrait/detect'
import {
  classifyFaces,
  defaultRules,
  measureFaces,
  type FaceReading,
  type ReviewRules,
} from '../../engine/portrait/review'
import { desktop } from '../../platform/desktop'
import { whiteBase } from '../../engine/sourcePixels'
import { loadFile } from '../../platform/storage'
import { isThumbnailURL } from '../../../desktop/thumbnail-url.mjs'
import { installed } from '../../platform/models'
import { useModels } from '../models/ModelCenter'
import './culling.css'

type Props = { photos: Photo[]; onClose: () => void; onApply: (ids: string[]) => void; onModels?: () => void }
const filters = ['全部', '推荐', '需复核', '相似组', '已勾选'] as const
type Filter = (typeof filters)[number]
const portraitFilters = [
  '不限人像',
  '已检出人脸',
  '多人合照',
  '疑似闭眼',
  '面部细节少',
  '面部偏暗',
  '面部过亮',
  '部分指标不可用',
  '未检出人脸',
  '无法复核',
] as const
type PortraitFilter = (typeof portraitFilters)[number]
type Scan = { faces: FaceReading[]; error?: string; fallback?: boolean }
type Summary = ReturnType<typeof classifyFaces> & Pick<Scan, 'error' | 'fallback'>

function inGroup(status: PortraitFilter, result?: Summary) {
  switch (status) {
    case '不限人像':
      return true
    case '无法复核':
      return !!result?.error
    case '已检出人脸':
      return !!result?.people.length
    case '多人合照':
      return (result?.people.length ?? 0) > 1
    case '部分指标不可用':
      return !!result?.people.some((p) => p.opening === null || p.detail === null || p.luma === null)
    case '未检出人脸':
      return !!result && !result.error && !result.people.length
    default:
      return !!result?.flags.includes(status)
  }
}

// Reuse saved meshes but measure the unedited photo. Do not retain any canvas
// or set of landmarks in this dialog after the current frame has been read.
async function inspect(photo: Photo, signal: AbortSignal): Promise<Scan> {
  const image = await sourceFor(photo, portraitEdge).catch(() => null)
  if (!image) return { faces: [], error: '原片读取失败' }
  try {
    if (signal.aborted) return { faces: [] }
    const saved = photo.edit.portrait?.landmarks.faces
    const detected = saved?.length
      ? undefined
      : await analyze(image, hardwareEnabled(), { facesOnly: true })
    if (detected?.engine === '未安装') return { faces: [], error: '人脸模型不可用' }
    const points = detected?.points.faces ?? saved ?? []
    if (signal.aborted || !points.length) return { faces: [] }
    const faces = measureFaces(read(image), points)
    return { faces, fallback: detected?.groupFailed, error: faces.length ? undefined : '面部轮廓不完整' }
  } catch {
    return { faces: [], error: '定位失败' }
  } finally {
    image.width = image.height = 1
  }
}

function useFaceReview(photos: Photo[]) {
  const [readings, setReadings] = useState(new Map<string, Scan>())
  const [state, setState] = useState<'idle' | 'running' | 'pausing'>('idle')
  const [rules, setRules] = useState(defaultRules)
  const [filter, setFilter] = useState<PortraitFilter>('不限人像')
  const job = useRef<AbortController | null>(null)
  useEffect(() => {
    setReadings(new Map())
    setFilter('不限人像')
    setState('idle')
    return () => {
      job.current?.abort()
      job.current = null
    }
  }, [photos])
  const summaries = useMemo(() => {
    const map = new Map<string, Summary>()
    for (const [id, entry] of readings)
      map.set(id, { ...classifyFaces(entry.faces, rules), error: entry.error, fallback: entry.fallback })
    return map
  }, [readings, rules])
  function pause() {
    if (!job.current) return
    setState('pausing')
    job.current.abort()
  }
  async function run() {
    if (job.current) return pause()
    if (!installed('face')) return
    const active = (job.current = new AbortController())
    const next = readings.size === photos.length ? new Map<string, Scan>() : new Map(readings)
    setState('running')
    if (!next.size) {
      setReadings(new Map())
      setFilter('不限人像')
    }
    let published = 0
    try {
      for (const photo of photos) {
        if (active.signal.aborted || !installed('face')) break
        if (next.has(photo.id)) continue
        const scan = await inspect(photo, active.signal)
        if (active.signal.aborted) break
        next.set(photo.id, scan)
        if (performance.now() - published > 100) {
          setReadings(new Map(next))
          published = performance.now()
          await new Promise((resolve) => setTimeout(resolve, 0))
        }
      }
    } finally {
      if (job.current === active) {
        job.current = null
        setReadings(next)
        setState('idle')
      }
    }
  }
  return { run, pause, state, rules, setRules, filter, setFilter, summaries }
}

function ReviewBar({
  review,
  count,
  disabled,
  onModels,
}: {
  review: ReturnType<typeof useFaceReview>
  count: number
  disabled: boolean
  onModels?: () => void
}) {
  const [expanded, expand] = useState(false)
  const { loaded } = useModels()
  const { rules, setRules, state, summaries } = review
  const done = summaries.size
  const totals = useMemo(() => {
    const all = [...summaries.values()]
    return portraitFilters.map((key) => all.filter((entry) => inGroup(key, entry)).length)
  }, [summaries])
  if (!installed('face'))
    return (
      <section className="cull-review">
        <ScanFace size={16} />
        <b>{tr('人像复核')}</b>
        <span>{tr('安装「面部精修」后可检查闭眼、面部曝光与细节。')}</span>
        {onModels && (
          <button disabled={!loaded} onClick={onModels} title={tr('退出挑图，查看可安装的模型')}>
            {tr('模型中心')}
            <ChevronRight size={14} />
          </button>
        )}
      </section>
    )
  const label =
    state === 'pausing'
      ? '正在暂停'
      : state === 'running'
        ? '暂停复核'
        : !done
          ? '开始人像复核'
          : done < count
            ? '继续复核'
            : '重新复核'
  return (
    <section className="cull-review">
      <button className="cr-run" disabled={disabled || state === 'pausing'} onClick={review.run}>
        <ScanFace size={16} />
        {tr(label)}
      </button>
      <span role="status">
        {!done && state === 'idle' ? tr('按原片检查闭眼、面部曝光与细节') : tr('{0} / {1} 张', done, count)}
      </span>
      {state !== 'idle' && <progress max={count} value={done} />}
      <div className="cr-space" />
      <select
        aria-label={tr('人像筛选')}
        value={review.filter}
        disabled={!done}
        onChange={(e) => review.setFilter(e.target.value as PortraitFilter)}
      >
        {portraitFilters.map((key, i) => (
          <option key={key} value={key}>
            {tr(key)}
            {key === '不限人像' ? '' : '　' + totals[i]}
          </option>
        ))}
      </select>
      <button aria-expanded={expanded} onClick={() => expand(!expanded)}>
        <Settings2 size={15} />
        {tr('复核规则')}
      </button>
      {expanded && (
        <div className="cr-settings">
          <label>
            {tr('敏感度')}
            <select
              value={rules.sensitivity}
              onChange={(e) =>
                setRules({ ...rules, sensitivity: e.target.value as ReviewRules['sensitivity'] })
              }
            >
              {['弱', '标准', '强'].map((k) => (
                <option key={k} value={k}>{tr(k)}</option>
              ))}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={rules.ignoreLaughter}
              onChange={(e) => setRules({ ...rules, ignoreLaughter: e.target.checked })}
            />
            {tr('张口笑时忽略闭眼')}
          </label>
          <label>
            <input
              type="checkbox"
              checked={rules.oneClear}
              onChange={(e) => setRules({ ...rules, oneClear: e.target.checked })}
            />
            {tr('一人清晰时忽略细节不足')}
          </label>
          <label>
            {tr('合照闭眼检测')}
            <select
              value={rules.groupLimit}
              onChange={(e) => setRules({ ...rules, groupLimit: Number(e.target.value) })}
            >
              {[0, 3, 5, 10].map((n) => (
                <option key={n} value={n}>
                  {n ? tr('超过 {0} 人跳过', n) : tr('不限人数')}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
    </section>
  )
}

function FaceDetail({
  photo,
  summary,
  checked,
  toggle,
  close,
}: {
  photo: Photo
  summary: Summary
  checked: boolean
  toggle: () => void
  close: () => void
}) {
  const modal = useRef<HTMLDialogElement>(null)
  const target = useRef<HTMLCanvasElement>(null)
  const [index, select] = useState(0)
  const [zoom, scale] = useState(0)
  const [source, setSource] = useState<ImageBitmap | HTMLCanvasElement>()
  const [failed, fail] = useState(false)
  const face = summary.people[index]
  useEffect(() => {
    const dialog = modal.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  useEffect(() => {
    let live = true
    let closeImage: (() => void) | undefined
    const load =
      photo.sample === undefined
        ? loadFile(photo.id).then((blob) => createImageBitmap(blob))
        : sourceFor(photo)
    load
      .then((image) => {
        if (image instanceof ImageBitmap) closeImage = () => image.close()
        if (live) setSource(image)
        else closeImage?.()
      })
      .catch(() => {
        if (live) fail(true)
      })
    return () => {
      live = false
      closeImage?.()
    }
  }, [photo])
  useEffect(() => {
    const c = target.current
    if (!c || !source) return
    const ctx = c.getContext('2d')!
    const { width, height } = sizeOf(photo, false)
    const factor = zoom || c.width / (face.size * width * 1.45)
    ctx.resetTransform()
    whiteBase(ctx)
    ctx.imageSmoothingQuality = 'high'
    ctx.translate(c.width / 2, c.height / 2)
    ctx.scale(factor, factor)
    ctx.translate((0.5 - face.x) * width, (0.5 - face.y) * height)
    // Built-in samples already have the requested orientation. For a file,
    // draw the decoded bitmap directly into this small canvas, not a full copy.
    if (photo.sample === undefined) {
      ctx.scale(photo.edit.mirror ? -1 : 1, 1)
      ctx.rotate((photo.edit.rotation * Math.PI) / 2)
    }
    ctx.drawImage(source, -source.width / 2, -source.height / 2)
  }, [source, face, photo, zoom])
  const percent = (value: number | null) => (value === null ? '无法判断' : Math.round(value * 100) + '%')
  return (
    <dialog
      ref={modal}
      className="cr-detail"
      aria-label={tr('原片人脸复核')}
      onKeyDown={(event) => {
        if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
          event.preventDefault()
          const delta = event.key === 'ArrowRight' ? 1 : -1
          select((index + delta + summary.people.length) % summary.people.length)
        }
      }}
      onCancel={(event) => {
        event.stopPropagation()
        event.preventDefault()
        close()
      }}
    >
      <header>
        <strong>{tr('原片人脸复核')}</strong>
        <span title={photo.name}>{photo.name}</span>
        <button aria-label={tr('关闭人脸复核')} onClick={close}>
          <X size={16} />
        </button>
      </header>
      <div className="cr-inner">
        <div className="cr-picture">
          <canvas ref={target} width={360} height={360} aria-label={tr('原片人脸局部')} />
          {!source && <span>{tr(failed ? '无法读取原片' : '正在读取原片…')}</span>}
        </div>
        <section>
          <b>
            {tr('人物')} {index + 1} / {summary.people.length}
          </b>
          {summary.people.length > 1 && (
            <div className="cr-people">
              {summary.people.map((p, i) => (
                <button
                  key={i}
                  aria-pressed={i === index}
                  aria-label={tr('人物 {0}', (i + 1))}
                  onClick={() => select(i)}
                >
                  {i + 1}
                  {!!p.flags.length && <i />}
                </button>
              ))}
            </div>
          )}
          <div className="cr-stats">
            <span>{tr('面部平均亮度')}</span>
            <b>{percent(face.luma === null ? null : face.luma / 255)}</b>
            <span>{tr('面部边缘强度')}</span>
            <b>{face.detail?.toFixed(1) ?? tr('无法判断')}</b>
            <span>{face.singleEye ? tr('可见单眼开合比') : tr('眼睛开合比')}</span>
            <b>{percent(face.opening)}</b>
            <span>{tr('检测图脸宽')}</span>
            <b>{Math.round(face.widthPx)} px</b>
          </div>
          <strong>
            {face.flags.map((flag) => tr(flag)).join(' · ') ||
              (face.detail === null || face.opening === null ? tr('部分指标不可用') : tr('未触发当前规则'))}
          </strong>
          <p>
            {face.singleEye ? tr('仅根据一侧眼睛估算。') : tr('按缩小的原片估算。')}
            {tr('小脸、侧脸或遮挡可能影响判断，请以原片为准。')}
          </p>
        </section>
      </div>
      <footer>
        {[0, 1, 2].map((n) => (
          <button key={n} aria-pressed={zoom === n} onClick={() => scale(n)}>
            {n ? n * 100 + '%' : tr('适应')}
          </button>
        ))}
        <button aria-pressed={checked} onClick={toggle}>
          {checked && <Check size={15} />}
          {checked ? tr('已勾选此图') : tr('勾选此图')}
        </button>
      </footer>
    </dialog>
  )
}

function localImage(url: string) {
  return url.startsWith('data:image/') || url.startsWith('blob:') || isThumbnailURL(url)
}

async function scan(thumb: string, ctx: CanvasRenderingContext2D) {
  if (!localImage(thumb)) return null
  const image = new Image()
  image.src = thumb
  await image.decode()
  const scale = Math.min(1, 224 / Math.max(image.naturalWidth, image.naturalHeight))
  const w = Math.max(1, Math.round(image.naturalWidth * scale))
  const h = Math.max(1, Math.round(image.naturalHeight * scale))
  ctx.clearRect(0, 0, w, h)
  ctx.drawImage(image, 0, 0, w, h)
  return measure(ctx.getImageData(0, 0, w, h))
}

export default function Culling({ photos, onClose, onApply, onModels }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [results, setResults] = useState<ReturnType<typeof recommend> | null>(null)
  const [progress, setProgress] = useState(0)
  const [filter, setFilter] = useState<Filter>('全部')
  const [limit, setLimit] = useState(50)
  const [manual, setManual] = useState<Set<string> | null>(null)
  const portrait = useFaceReview(photos)
  const [detail, openDetail] = useState<Photo>()
  const current = detail && portrait.summaries.get(detail.id)

  useEffect(() => {
    const modal = dialog.current!
    modal.showModal()
    return () => modal.close()
  }, [])
  useEffect(() => {
    let stopped = false
    async function run() {
      setResults(null)
      setProgress(0)
      setManual(null)
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 224
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      const stats: Array<Measurement | null> = []
      for (const photo of photos) {
        if (stopped) return
        stats.push(ctx ? await scan(photo.thumb, ctx).catch(() => null) : null)
        if (stopped) return
        if (stats.length % 16 === 0) {
          setProgress(stats.length)
          await new Promise((resolve) => setTimeout(resolve, 0))
        }
      }
      if (!stopped) setResults(recommend(stats))
    }
    void run()
    return () => {
      stopped = true
    }
  }, [photos])

  const entries = useMemo(
    () =>
      (results?.length === photos.length ? results : []).map((r, i) => ({
        ...r,
        photo: photos[i],
        review: !r.stats || !!r.stats.issues.length,
      })),
    [results, photos],
  )
  const suggested = useMemo(
    () =>
      new Set(
        entries
          .filter((e) => e.suggested)
          .sort((a, b) => b.stats!.quality - a.stats!.quality)
          .slice(0, Math.ceil((photos.length * limit) / 100))
          .map((e) => e.photo.id),
      ),
    [entries, limit, photos.length],
  )
  const chosen = manual ?? suggested
  const subset = entries.filter((e) => inGroup(portrait.filter, portrait.summaries.get(e.photo.id)))
  const groups = new Set(subset.filter((e) => e.group).map((e) => e.group)).size
  function needsReview(id: string, base: boolean) {
    const extra = portrait.summaries.get(id)
    return base || !!extra?.error || !!extra?.flags.length
  }
  const counts = [
    subset.length,
    subset.filter((e) => suggested.has(e.photo.id)).length,
    subset.filter((e) => needsReview(e.photo.id, e.review)).length,
    groups,
    subset.filter((e) => chosen.has(e.photo.id)).length,
  ]
  const visible = subset.filter(({ photo, group, review }) => {
    if (filter === '推荐') return suggested.has(photo.id)
    if (filter === '需复核') return needsReview(photo.id, review)
    if (filter === '相似组') return group > 0
    if (filter === '已勾选') return chosen.has(photo.id)
    return true
  })
  if (filter === '相似组') visible.sort((a, b) => a.group - b.group)
  const outside = chosen.size - visible.filter((e) => chosen.has(e.photo.id)).length
  function toggle(id: string) {
    const next = new Set(chosen)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setManual(next)
  }

  return (
    <dialog
      className="cull-dialog"
      ref={dialog}
      aria-label={tr('智能挑图')}
      onKeyDown={(e) => e.stopPropagation()}
      onKeyUp={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <header>
        <ScanSearch size={19} />
        <strong>{tr('智能挑图')}</strong>
        <span>{tr('本地分析 ·')} {tr('{0} 张', photos.length)}</span>
        <button aria-label={tr('关闭智能挑图')} onClick={onClose}>
          <X size={17} />
        </button>
      </header>
      <div className="cull-controls">
        <div role="group" aria-label={tr('挑图筛选')}>
          {filters.map((label, index) => (
            <button
              key={label}
              aria-pressed={filter === label}
              disabled={!results}
              onClick={() => setFilter(label)}
            >
              {tr(label)} <span>{counts[index]}</span>
            </button>
          ))}
        </div>
        <label title={tr('按全组照片的比例限制推荐数量，切换时重新勾选推荐照片')}>
          {tr('推荐上限')}
          <select
            value={limit}
            disabled={!results}
            onChange={(e) => {
              setLimit(Number(e.target.value))
              setManual(null)
            }}
          >
            {[25, 50, 75, 100].map((n) => (
              <option value={n} key={n}>
                {n === 100 ? tr('不限') : n + '%'}
              </option>
            ))}
          </select>
        </label>
        {desktop && (
          <ReviewBar
            review={portrait}
            count={photos.length}
            disabled={!results || !photos.length}
            onModels={onModels}
          />
        )}
      </div>
      <div className="cull-grid" key={filter + portrait.filter}>
        {!results ? (
          <div className="cull-empty" role="status">
            {tr('正在检查缩略图')}　{progress} / {photos.length}
            <progress max={Math.max(photos.length, 1)} value={progress} />
          </div>
        ) : !visible.length ? (
          <div className="cull-empty">
            {filter === '相似组' ? tr('没有发现构图相近的照片') : tr('此分类下暂无照片')}
          </div>
        ) : (
          visible.map(({ photo, stats, group, review }) => {
            const recommended = suggested.has(photo.id)
            const checked = chosen.has(photo.id)
            const summary = portrait.summaries.get(photo.id)
            return (
              <div className="cull-card" key={photo.id}>
                <button
                  className="cull-item"
                  aria-label={photo.name}
                  title={photo.name}
                  aria-pressed={checked}
                  onClick={() => toggle(photo.id)}
                >
                  <span className="cull-image">
                    {stats && localImage(photo.thumb) ? (
                      <img loading="lazy" src={photo.thumb} alt="" />
                    ) : (
                      '无缩略图'
                    )}
                    {group > 0 && <span className="cull-group">{tr('相似组')} {group}</span>}
                    <span className="cull-check">{checked && <Check size={14} strokeWidth={3} />}</span>
                  </span>
                  <span className="cull-name">
                    <span>{photo.name}</span>
                    {recommended && <b>{tr('推荐')}</b>}
                  </span>
                  <span
                    className="cull-detail"
                    title={tr('平均亮度百分比和边缘强度。缩略图中的细节较少时需人工复核。')}
                  >
                    {stats
                      ? tr('亮度 {0}%　边缘强度 {1}', Math.round(stats.brightness / 2.55), stats.detail.toFixed(1))
                      : tr('无法分析')}
                  </span>
                  {review && (
                    <span className="cull-warn">{stats ? stats.issues.map((flag) => tr(flag)).join(' · ') : tr('请手动复核')}</span>
                  )}
                </button>
                {summary &&
                  (summary.people.length ? (
                    <button
                      className={'cr-open' + (summary.flags.length ? ' flagged' : '')}
                      title={summary.fallback ? tr('合照增强不可用，已使用基础识别') : tr('点击放大原片人脸')}
                      aria-label={tr('查看人脸 {0}', photo.name)}
                      onClick={() => {
                        portrait.pause()
                        openDetail(photo)
                      }}
                    >
                      <ScanFace size={14} />
                      <span>
                        {tr('{0} 人 ·', summary.people.length)}{' '}
                        {summary.flags.map((flag) => tr(flag)).join(' · ') ||
                          (inGroup('部分指标不可用', summary) ? tr('部分指标不可用') : tr('查看人脸'))}
                      </span>
                      <ChevronRight size={14} />
                    </button>
                  ) : (
                    <span className={'cr-none' + (summary.error ? ' flagged' : '')}>
                      {tr(summary.error) ?? tr('未检出人脸')}
                    </span>
                  ))}
              </div>
            )
          })
        )}
      </div>
      <footer>
        <p>
          {tr('按缩略图亮度和边缘强度推荐，相似组最多推荐一张。')}
          <br />
          {outside > 0
            ? tr('另有 {0} 张已勾选照片不在当前视图，将一起收藏。', outside)
            : portrait.summaries.size
              ? tr('点击人脸栏可放大原片。筛选不改变勾选。')
              : tr('点击照片可更改勾选。未勾选的照片保留原有收藏状态。')}
        </p>
        <button disabled={!manual} onClick={() => setManual(null)}>
          {tr('恢复推荐')}
        </button>
        <button disabled={!chosen.size} onClick={() => setManual(new Set())}>
          {tr('清空勾选')}
        </button>
        <button onClick={onClose}>{tr('取消')}</button>
        <button
          className="primary"
          disabled={!results || !chosen.size}
          onClick={() => onApply(photos.filter((p) => chosen.has(p.id)).map((p) => p.id))}
        >
          <Heart size={14} fill="currentColor" />
          {tr('收藏勾选（{0}）', chosen.size)}
        </button>
      </footer>
      {detail && current && (
        <FaceDetail
          key={detail.id}
          photo={detail}
          summary={current}
          checked={chosen.has(detail.id)}
          toggle={() => toggle(detail.id)}
          close={() => openDetail(undefined)}
        />
      )}
    </dialog>
  )
}
