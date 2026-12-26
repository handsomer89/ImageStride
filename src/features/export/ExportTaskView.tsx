import { useMemo, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, Download, ListChecks, TriangleAlert } from 'lucide-react'
import type { Photo } from '../../core/model'
import type { ExportTask, Receipt } from './exportTask'
import type { PlannedFile } from './exportPresets'

type Action = { task: ExportTask | null; count: number; onClick: () => void }

export function ExportAction({ task, count, onClick }: Action) {
  if (!task)
    return (
      <button className="primary export-action" onClick={onClick} disabled={count === 0}>
        <Download size={16} />
        导出{count > 1 ? ' (' + count + ')' : ''}
      </button>
    )
  const { kind, total, finished, failed, percent } = task
  const status =
    kind === 'running'
      ? '正在导出'
      : kind === 'paused'
        ? '导出已暂停'
        : kind === 'failed'
          ? '导出失败'
          : '导出完成'
  const Icon = kind === 'done' ? Check : kind === 'failed' ? TriangleAlert : ListChecks
  return (
    <button
      className="primary export-action ex-activity"
      title={status + ' · ' + finished + ' / ' + total + '，点击查看导出列表'}
      aria-label={'导出列表 · ' + status + ' ' + finished + ' / ' + total}
      onClick={onClick}
    >
      <Icon size={16} />
      {kind === 'running'
        ? '导出 ' + percent + '%'
        : kind === 'paused'
          ? '已暂停'
          : kind === 'failed'
            ? failed + ' 张失败'
            : '已导出'}
      {kind === 'running' && <span style={{ width: percent + '%' }} />}
    </button>
  )
}

type Props = {
  items: Photo[]
  files: PlannedFile[]
  written: ReadonlyMap<string, Receipt>
  errors: ReadonlyMap<string, string>
  running?: string
  current: number
  onSelect: (i: number) => void
  folder: string
}

export default function ExportTaskView({
  items,
  files,
  written,
  errors,
  running,
  current,
  onSelect,
  folder,
}: Props) {
  const [failedOnly, filter] = useState(false)
  const failure = failedOnly && errors.size > 0
  const rows = useMemo(() => {
    const order = items.map((_, i) => i)
    return failure ? order.filter((i) => errors.has(items[i].id)) : order
  }, [items, failure, errors])
  const pageSize = 8
  const pages = Math.max(1, Math.ceil(rows.length / pageSize))
  const shown = Math.max(0, Math.floor(rows.indexOf(current) / pageSize))
  const offset = shown * pageSize
  const mixed = Array.from(written.values()).some((saved) => saved.folder !== folder)
  return (
    <section className="ex-run" aria-label="导出列表">
      <div className="ex-run-head">
        <button aria-pressed={!failure} onClick={() => filter(false)}>
          全部 {items.length}
        </button>
        <button
          aria-pressed={failure}
          disabled={!errors.size}
          onClick={() => {
            filter(true)
            onSelect(
              Math.max(
                0,
                items.findIndex((item) => errors.has(item.id)),
              ),
            )
          }}
        >
          失败 {errors.size}
        </button>
        <span>
          已写入 {written.size} / {items.length}
        </span>
      </div>
      <div className="ex-run-items">
        {rows.slice(offset, offset + pageSize).map((i) => {
          const { id, name } = items[i]
          const saved = written.get(id)
          const reason = errors.get(id)
          const writing = running === id
          const filename = saved?.name ?? files[i].name
          const status = saved ? '完成' : writing ? '处理中' : reason ? '失败' : '待处理'
          return (
            <button
              key={id}
              aria-current={i === current}
              className={reason ? 'failed' : writing ? 'writing' : ''}
              title={name + ' → ' + filename + (saved ? ' · ' + saved.folder : '')}
              onClick={() => onSelect(i)}
            >
              <span>{i + 1}</span>
              <span>{filename}</span>
              <b>{status}</b>
              {reason && <small>{reason}</small>}
              {saved && saved.folder !== folder && <small>已写入 {saved.folder}</small>}
            </button>
          )
        })}
      </div>
      {pages > 1 && (
        <div className="ex-run-pager">
          <button
            aria-label="上一页任务"
            disabled={shown === 0}
            onClick={() => onSelect(rows[offset - pageSize])}
          >
            <ChevronLeft size={15} />
          </button>
          {shown + 1} / {pages}
          <button
            aria-label="下一页任务"
            disabled={shown === pages - 1}
            onClick={() => onSelect(rows[offset + pageSize])}
          >
            <ChevronRight size={15} />
          </button>
        </div>
      )}
      <small>
        {mixed
          ? '已写入的照片保留在先前选择的文件夹。'
          : '按开始导出时的修图结果输出。之后的编辑请另行导出。'}
      </small>
    </section>
  )
}
