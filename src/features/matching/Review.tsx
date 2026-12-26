import { useEffect, useRef, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, Expand, X } from 'lucide-react'
import type { Photo } from '../../core/model'
import { sourceFor } from '../../engine/render'
import {
  scoreText,
  selectedCandidate,
  type MatchRow,
  type Choice,
  type Candidate,
} from '../../engine/matching/rank'

type Props = {
  photo: Photo
  row: MatchRow
  choice?: Choice
  pick: (c?: Candidate) => void
}

function avatars({ photo, row, choice, pick }: Props) {
  return row.candidates.map((c) => (
    <button
      key={c.index}
      type="button"
      aria-label={photo.name + ' 人物 ' + (c.index + 1)}
      disabled={c.warning === '超出裁剪'}
      title={'人物 ' + (c.index + 1) + ' · ' + (c.warning ?? '点击选择这位人物') + ' · ' + scoreText(c)}
      aria-pressed={choice?.index === c.index}
      onClick={() => pick(c)}
    >
      <img alt="" src={c.avatar} />
      {choice?.index === c.index && <Check size={13} />}
      <small>{c.score === undefined ? '人物 ' + (c.index + 1) : scoreText(c)}</small>
    </button>
  ))
}

export function ReviewRow(props: Props & { inspect: () => void }) {
  const { photo, row, choice, pick, inspect } = props
  const selected = selectedCandidate(row, choice)
  const suggested = row.candidates.find((c) => c.index === row.best)
  const high = row.verdict === 'likely'
  const state = selected && choice?.manual ? '已手选' : row.reason
  return (
    <div
      className={'mt-row' + (selected ? ' mt-selected' : '')}
      data-id={photo.id}
      data-verdict={row.verdict}
    >
      <input
        type="checkbox"
        aria-label={'选择 ' + photo.name}
        disabled={!selected && !high}
        checked={!!selected}
        title={!selected && !high ? '请先点选目标人物' : '是否同步到这张照片'}
        onChange={(e) => pick(e.target.checked ? suggested : undefined)}
      />
      <button
        type="button"
        className="mt-thumbnail"
        onClick={inspect}
        disabled={!row.candidates.length}
        aria-label={'查看 ' + photo.name}
      >
        <img src={photo.thumb} alt="" loading="lazy" />
        <Expand size={13} />
      </button>
      <div className="mt-file">
        <strong title={photo.name}>{photo.name}</strong>
        <small>{row.candidates.length > 0 ? row.candidates.length + ' 张脸' : '—'}</small>
      </div>
      <div className="mt-avatars">{avatars(props)}</div>
      <div className="mt-result">
        <span data-kind={selected ? 'chosen' : row.verdict}>{state}</span>
        {selected ? (
          <button type="button" onClick={() => pick()}>
            跳过
          </button>
        ) : (
          row.candidates.length > 0 && (
            <button type="button" onClick={inspect}>
              核对人物
            </button>
          )
        )}
      </div>
    </div>
  )
}

type ZoomProps = Props & { source: Candidate; prev?: () => void; next?: () => void; close: () => void }

export function CheckPerson(props: ZoomProps) {
  const { row, choice, photo, source, pick, close, prev, next } = props
  const dialog = useRef<HTMLDialogElement>(null)
  const [preview, change] = useState<{ id: string; url: string; aspect: number }>()
  const [failure, fail] = useState(false)
  const selected = selectedCandidate(row, choice)
  const shown = selected ?? row.candidates.find((c) => c.index === row.best) ?? row.candidates[0]
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  useEffect(() => {
    let live = true
    fail(false)
    sourceFor(photo, 900)
      .then((c) => {
        try {
          if (live) change({ id: photo.id, url: c.toDataURL('image/jpeg', 0.94), aspect: c.width / c.height })
        } finally {
          c.width = c.height = 1
        }
      })
      .catch(() => {
        if (live) fail(true)
      })
    return () => {
      live = false
    }
  }, [photo])
  return (
    <dialog
      ref={dialog}
      className="mt-check"
      aria-label="核对人物"
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'ArrowLeft') prev?.()
        if (e.key === 'ArrowRight') next?.()
      }}
      onCancel={(e) => {
        e.preventDefault()
        e.stopPropagation()
        close()
      }}
    >
      <header>
        <strong>核对人物</strong>
        <span>{photo.name}</span>
        <button type="button" aria-label="关闭核对" onClick={close}>
          <X size={18} />
        </button>
      </header>
      <div className="mt-view">
        <div className="mt-full">
          {preview?.id === photo.id ? (
            <div>
              <img
                src={preview.url}
                style={{ width: `min(100cqw, ${preview.aspect * 100}cqh)` }}
                alt="目标原片"
              />
              {row.candidates.map((c) => (
                <button
                  type="button"
                  key={c.index}
                  aria-label={'指定人物 ' + (c.index + 1)}
                  disabled={c.warning === '超出裁剪'}
                  aria-pressed={selected?.index === c.index}
                  onClick={() => pick(c)}
                  style={{
                    left: c.area.x * 100 + '%',
                    top: c.area.y * 100 + '%',
                    width: c.area.size * 94 + '%',
                    height: c.area.size * 105 * preview.aspect + '%',
                  }}
                >
                  <b>{c.index + 1}</b>
                </button>
              ))}
            </div>
          ) : (
            <span>{failure ? '原片读取失败' : '读取原片…'}</span>
          )}
        </div>
        <aside>
          <div className="mt-comp">
            <span>
              <img src={source.avatar} alt="样片人物" />
              样片人物
            </span>
            <span>
              <img src={shown.avatar} alt="目标人物" />
              {selected ? '已选 ' : '候选 '}
              {shown.index + 1}
            </span>
          </div>
          <p>点击原片上的方框或下方头像指定人物</p>
          <div className="mt-avatars">{avatars(props)}</div>
          <small>
            {shown.warning ?? row.reason} · {scoreText(shown)}
          </small>
        </aside>
      </div>
      <footer>
        <button type="button" disabled={!prev} onClick={prev}>
          <ChevronLeft size={15} />
          上一张
        </button>
        <button type="button" disabled={!next} onClick={next}>
          下一张
          <ChevronRight size={15} />
        </button>
        <button
          type="button"
          onClick={() => {
            pick()
            if (next) next()
            else close()
          }}
        >
          跳过本张
        </button>
        <button type="button" className="primary" onClick={close}>
          完成核对
        </button>
      </footer>
    </dialog>
  )
}

export type SyncReport = {
  applied: number
  details: { id: string; name: string; partial: boolean; reason: string }[]
}

export function SyncSummary({ report, close }: { report: SyncReport; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  const partial = report.details.filter((d) => d.partial).length
  return (
    <dialog
      className="mt-check mt-summary"
      ref={dialog}
      aria-label="人物同步报告"
      onCancel={(e) => {
        e.preventDefault()
        e.stopPropagation()
        close()
      }}
    >
      <header>
        <strong>人物同步报告</strong>
        <span>
          全部生效 {report.applied - partial} · 部分生效 {partial} · 跳过 {report.details.length - partial}
        </span>
        <button type="button" aria-label="关闭同步报告" onClick={close}>
          <X size={18} />
        </button>
      </header>
      <ul>
        {report.details.map((item) => (
          <li key={item.id}>
            <strong title={item.name}>{item.name}</strong>
            <span>{item.partial ? '部分生效' : '已跳过'}</span>
            <span>{item.reason}</span>
          </li>
        ))}
      </ul>
      <footer>
        <span>{report.applied ? '已生效的调整可用 Ctrl+Z 整批撤销。' : '本次未修改任何照片。'}</span>
        <button type="button" className="primary" onClick={close}>
          {report.applied ? '完成' : '返回核对'}
        </button>
      </footer>
    </dialog>
  )
}
