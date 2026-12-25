import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ScanSearch, Star, X } from 'lucide-react'
import type { Photo } from '../../core/model'
import { measure, recommend, type Measurement } from '../../engine/culling'
import './culling.css'

type Props = { photos: Photo[]; onClose: () => void; onApply: (ids: string[]) => void }
const filters = ['全部', '推荐', '需复核', '相似组', '已勾选'] as const
type Filter = (typeof filters)[number]

function localImage(url: string) {
  return url.startsWith('data:image/') || url.startsWith('blob:')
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

export default function Culling({ photos, onClose, onApply }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [results, setResults] = useState<ReturnType<typeof recommend> | null>(null)
  const [progress, setProgress] = useState(0)
  const [filter, setFilter] = useState<Filter>('全部')
  const [limit, setLimit] = useState(50)
  const [manual, setManual] = useState<Set<string> | null>(null)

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
      (results ?? []).map((r, i) => ({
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
  const groups = new Set(entries.filter((e) => e.group).map((e) => e.group)).size
  const counts = [entries.length, suggested.size, entries.filter((e) => e.review).length, groups, chosen.size]
  const visible = entries.filter(({ photo, group, review }) => {
    if (filter === '推荐') return suggested.has(photo.id)
    if (filter === '需复核') return review
    if (filter === '相似组') return group > 0
    if (filter === '已勾选') return chosen.has(photo.id)
    return true
  })
  if (filter === '相似组') visible.sort((a, b) => a.group - b.group)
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
      aria-label="智能挑图"
      onKeyDown={(e) => e.stopPropagation()}
      onKeyUp={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <header>
        <ScanSearch size={19} />
        <strong>智能挑图</strong>
        <span>本地分析 · {photos.length} 张</span>
        <button aria-label="关闭智能挑图" onClick={onClose}>
          <X size={17} />
        </button>
      </header>
      <div className="cull-controls">
        <div role="group" aria-label="挑图筛选">
          {filters.map((label, index) => (
            <button
              key={label}
              aria-pressed={filter === label}
              disabled={!results}
              onClick={() => setFilter(label)}
            >
              {label} <span>{counts[index]}</span>
            </button>
          ))}
        </div>
        <label title="按全组照片的比例限制推荐数量，切换时重新勾选推荐照片">
          推荐上限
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
                {n === 100 ? '不限' : n + '%'}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="cull-grid" key={filter}>
        {!results ? (
          <div className="cull-empty" role="status">
            正在检查缩略图　{progress} / {photos.length}
            <progress max={Math.max(photos.length, 1)} value={progress} />
          </div>
        ) : !visible.length ? (
          <div className="cull-empty">
            {filter === '相似组' ? '没有发现构图相近的照片' : '此分类下暂无照片'}
          </div>
        ) : (
          visible.map(({ photo, stats, group, review }) => {
            const recommended = suggested.has(photo.id)
            const checked = chosen.has(photo.id)
            return (
              <button
                className="cull-item"
                key={photo.id}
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
                  {group > 0 && <span className="cull-group">相似组 {group}</span>}
                  <span className="cull-check">{checked && <Check size={14} strokeWidth={3} />}</span>
                </span>
                <span className="cull-name">
                  <span>{photo.name}</span>
                  {recommended && <b>推荐</b>}
                </span>
                <span
                  className="cull-detail"
                  title="平均亮度百分比和边缘强度。缩略图中的细节较少时需人工复核。"
                >
                  {stats
                    ? '亮度 ' + Math.round(stats.brightness / 2.55) + '%　边缘强度 ' + stats.detail.toFixed(1)
                    : '无法分析'}
                </span>
                {review && (
                  <span className="cull-warn">{stats ? stats.issues.join(' · ') : '请手动复核'}</span>
                )}
              </button>
            )
          })
        )}
      </div>
      <footer>
        <p>
          按缩略图亮度和边缘强度推荐，相似组最多推荐一张。
          <br />
          点击照片可更改勾选。仅更新星标，不删除文件。
        </p>
        <button disabled={!manual} onClick={() => setManual(null)}>
          恢复推荐
        </button>
        <button disabled={!chosen.size} onClick={() => setManual(new Set())}>
          清空勾选
        </button>
        <button onClick={onClose}>取消</button>
        <button
          className="primary"
          disabled={!results || !chosen.size}
          onClick={() => onApply(photos.filter((p) => chosen.has(p.id)).map((p) => p.id))}
        >
          <Star size={14} fill="currentColor" />
          标为 5 星（{chosen.size}）
        </button>
      </footer>
    </dialog>
  )
}
