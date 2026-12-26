import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  Eye,
  LoaderCircle,
  Repeat2,
  Star,
  TriangleAlert,
} from 'lucide-react'
import type { Photo } from '../../core/model'
import type { Reading, Row } from '../../engine/harmonize/batch'

export function Thumbnail({
  photo,
  role,
  image,
  problem,
}: {
  photo: Photo
  role: string
  image?: ImageData
  problem?: string
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    if (image && ref.current) ref.current.getContext('2d')!.putImageData(image, 0, 0)
  }, [image])
  return (
    <figure className="hm-picture">
      <figcaption>
        <strong>{role}</strong>
        <span title={photo.name}>{photo.name}</span>
      </figcaption>
      <div>
        {problem ? (
          <span className="hm-error">
            <TriangleAlert size={18} />
            {problem}
          </span>
        ) : image ? (
          <canvas width={image.width} height={image.height} ref={ref} aria-label={role + '预览'} />
        ) : (
          <span className="hm-wait">
            <LoaderCircle size={17} />
            正在生成预览
          </span>
        )}
      </div>
    </figure>
  )
}

type ReviewProps = {
  source: Photo
  target: Photo
  reference?: ImageData
  before?: ImageData
  image?: ImageData
  sourceReading?: Reading
  targetReading?: Reading
  error?: string
  pending?: boolean
  notice?: string
  choose: () => void
  position: number
  count: number
  navigate: (delta: number) => void
  peek: boolean
  hold: (on: boolean) => void
}

export function Review({
  source,
  target,
  reference,
  before,
  image,
  sourceReading,
  targetReading,
  error,
  pending,
  notice,
  choose,
  position,
  count,
  navigate,
  peek,
  hold,
}: ReviewProps) {
  const [compare, setCompare] = useState(false)
  const from = sourceReading && 'error' in sourceReading ? sourceReading.error : undefined
  const to = targetReading && 'error' in targetReading ? targetReading.error : undefined
  return (
    <>
      <div className="hm-tools">
        <div className="hm-tabs" role="group" aria-label="统一效果对比">
          <button aria-pressed={!compare} onClick={() => setCompare(false)}>
            对照参考
          </button>
          <button aria-pressed={compare} onClick={() => setCompare(true)}>
            调整前后
          </button>
        </div>
        <button
          type="button"
          className="hm-peek"
          aria-pressed={peek}
          title="按住空格查看调整前"
          onPointerDown={(e) => {
            if (e.button !== 0) return
            e.currentTarget.setPointerCapture(e.pointerId)
            hold(true)
          }}
          onLostPointerCapture={() => hold(false)}
          onPointerUp={() => hold(false)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') hold(true)
          }}
          onKeyUp={(e) => {
            if (e.key === 'Enter') hold(false)
          }}
          onBlur={() => hold(false)}
        >
          <Eye size={15} />
          按住看调整前
        </button>
        <div className="hm-pager">
          <button
            title="上一张（←）"
            aria-label="上一张目标"
            disabled={position <= 0}
            onClick={() => navigate(-1)}
          >
            <ChevronLeft size={16} />
          </button>
          <span>
            {position + 1} / {count}
          </span>
          <button
            title="下一张（→）"
            aria-label="下一张目标"
            disabled={position >= count - 1}
            onClick={() => navigate(1)}
          >
            <ChevronRight size={16} />
          </button>
        </div>
      </div>
      <div className="hm-gallery">
        <Thumbnail
          photo={compare ? target : source}
          role={compare ? '调整前' : '参考图'}
          image={compare ? before : reference}
          problem={compare ? to : from}
        />
        <Thumbnail
          photo={target}
          role={peek ? '调整前' : pending ? '更新中…' : '统一后'}
          image={peek ? before : image}
          problem={to ?? (peek ? undefined : (error ?? (from ? '请更换参考图' : undefined)))}
        />
      </div>
      <div className="hm-caption">
        {notice ? (
          <span className="hm-watch">
            <TriangleAlert size={14} />
            {notice}
          </span>
        ) : (
          <span>
            <ArrowLeftRight size={14} />
            左右键切换照片，按住空格查看调整前
          </span>
        )}
        <button disabled={!before} onClick={choose} title="用这张照片当前保存的调整作为参考">
          <Repeat2 size={14} />
          设为参考
        </button>
      </div>
    </>
  )
}

function state(row: Row) {
  if (!row.included) return '不参与'
  if (!row.reading) return '待分析'
  if ('error' in row.reading) return '已跳过'
  if (!row.plan) return '等待参考'
  if (row.individual !== undefined) return '本张 ' + row.individual
  if (row.plan.review) return '待复核'
  if (!row.plan.fields.length) return row.plan.protected.length ? '已保护' : '无变化'
  return row.plan.fields.length + ' 项'
}

type FilmProps = {
  list: Photo[]
  source: Photo
  reference?: ImageData
  active: Photo
  rows: Map<string, Row>
  show: (p: Photo) => void
  toggle: (id: string) => void
}

export function Film({ list, source, reference, active, rows, show, toggle }: FilmProps) {
  const bar = useRef<HTMLDivElement>(null)
  const pinned = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    if (reference && pinned.current) pinned.current.getContext('2d')!.putImageData(reference, 0, 0)
  }, [reference])
  const [page, setPage] = useState(0)
  const pages = Math.ceil(list.length / 40)
  const index = list.findIndex((p) => p.id === active.id)
  useEffect(() => setPage(Math.floor(Math.max(0, index) / 40)), [active.id, index])
  useLayoutEffect(() => {
    const container = bar.current!
    const selected = container.querySelector<HTMLButtonElement>('[aria-pressed=true]')
    if (!selected) {
      container.scrollLeft = 0
      return
    }
    const outer = container.getBoundingClientRect()
    const item = selected.getBoundingClientRect()
    if (item.left < outer.left || item.right > outer.right)
      container.scrollLeft += item.left - outer.left - (outer.width - item.width) / 2
  }, [active.id, page])
  return (
    <div className="hm-film">
      <div className="hm-pinned" title={'参考图 · ' + source.name}>
        {reference ? (
          <canvas ref={pinned} width={reference.width} height={reference.height} aria-hidden="true" />
        ) : (
          <img src={source.thumb} alt="" />
        )}
        <span>
          <Star size={11} fill="currentColor" />
          参考
        </span>
      </div>
      {pages > 1 && (
        <button aria-label="上一组" disabled={!page} onClick={() => setPage(page - 1)}>
          <ChevronLeft size={15} />
        </button>
      )}
      <div
        className="hm-reel"
        ref={bar}
        onWheel={(e) => {
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY
        }}
      >
        {list.slice(page * 40, page * 40 + 40).map((photo) => {
          const row = rows.get(photo.id)!
          const fail = row.reading && 'error' in row.reading ? row.reading.error : undefined
          return (
            <div key={photo.id} className={'hm-item' + (!row.included ? ' hm-off' : '')}>
              <button
                aria-pressed={photo.id === active.id}
                aria-label={'查看 ' + photo.name}
                title={[photo.name, fail, ...(row.plan?.notes ?? [])].filter(Boolean).join(' · ')}
                onClick={() => show(photo)}
              >
                <img src={photo.thumb} alt="" loading="lazy" />
                <span className={fail || row.plan?.review ? 'hm-warn' : ''}>{state(row)}</span>
              </button>
              <input
                type="checkbox"
                checked={row.included}
                aria-label={'参与统一 ' + photo.name}
                onChange={() => toggle(photo.id)}
              />
            </div>
          )
        })}
      </div>
      {pages > 1 && (
        <button aria-label="下一组" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>
          <ChevronRight size={15} />
        </button>
      )}
    </div>
  )
}
