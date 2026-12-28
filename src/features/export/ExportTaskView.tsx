import { presetTitle } from '../presets/display'
import { recipeWarnings } from '../presets/feedback'
import { tr } from '../../i18n/index'
import { useMemo, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, Download, ListChecks, TriangleAlert } from 'lucide-react'
import type { Photo } from '../../core/model'
import type { ExportTask, Receipt } from './exportTask'
import type { PlannedFile } from './exportPresets'
import type { ExportLook } from './exportLook'

type Action = { task: ExportTask | null; count: number; onClick: () => void }

export function ExportAction({ task, count, onClick }: Action) {
  if (!task)
    return (
      <button className="primary export-action" onClick={onClick} disabled={count === 0}>
        <Download size={16} />
        {tr('导出')}
        {count > 1 ? ' (' + count + ')' : ''}
      </button>
    )
  const { kind, total, finished, failed, percent, incomplete, fallbacks } = task
  const status =
    kind === 'running'
      ? '正在导出'
      : kind === 'paused'
        ? '导出已暂停'
        : kind === 'failed'
          ? '导出失败'
          : '导出完成'
  const Icon =
    kind === 'failed' || (kind === 'done' && (incomplete || fallbacks))
      ? TriangleAlert
      : kind === 'done'
        ? Check
        : ListChecks
  const note = (incomplete ? tr(' · {0} 张有预设提示', incomplete) : '') +
    (fallbacks ? tr(' · {0} 张已切换为普通导出', fallbacks) : '')
  return (
    <button
      className="primary export-action ex-activity"
      title={tr('{0} · {1} / {2}{3}，点击查看导出列表', tr(status), finished, total, note)}
      aria-label={tr('导出列表 · {0} {1} / {2}{3}', tr(status), finished, total, note)}
      onClick={onClick}
    >
      <Icon size={16} />
      {kind === 'running'
        ? tr('导出 {0}%', percent)
        : kind === 'paused'
          ? tr('已暂停')
          : kind === 'failed'
            ? tr('{0} 张失败', failed)
            : incomplete || fallbacks
              ? tr('导出有提示')
              : tr('已导出')}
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
  look?: ExportLook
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
  look,
}: Props) {
  const [scope, filter] = useState<'all' | 'failed' | 'partial' | 'fallback'>('all')
  const { partial, fallback } = useMemo(() => {
    const partial = new Set<string>()
    const fallback = new Set<string>()
    written.forEach((result, id) => {
      if (result.warnings?.length) partial.add(id)
      if (result.fallback) fallback.add(id)
    })
    return { partial, fallback }
  }, [written])
  const matches = { all: undefined, failed: errors, partial, fallback }[scope]
  const rows = useMemo(() => {
    const order = items.map((_, i) => i)
    return matches?.size ? order.filter((i) => matches.has(items[i].id)) : order
  }, [items, matches])
  const pageSize = 8
  const pages = Math.max(1, Math.ceil(rows.length / pageSize))
  const shown = Math.max(0, Math.floor(rows.indexOf(current) / pageSize))
  const offset = shown * pageSize
  const mixed = Array.from(written.values()).some((saved) => saved.folder !== folder)
  return (
    <section className="ex-run" aria-label={tr('导出列表')}>
      <div className="ex-run-head">
        <button aria-pressed={!matches?.size} onClick={() => filter('all')}>
          {tr('全部')} {items.length}
        </button>
        <button
          aria-pressed={scope === 'failed' && !!errors.size}
          disabled={!errors.size}
          onClick={() => {
            filter('failed')
            onSelect(
              Math.max(
                0,
                items.findIndex((item) => errors.has(item.id)),
              ),
            )
          }}
        >
          {tr('失败')} {errors.size}
        </button>
        {!!partial.size && (
          <button
            aria-pressed={scope === 'partial'}
            onClick={() => {
              filter('partial')
              onSelect(items.findIndex((item) => partial.has(item.id)))
            }}
          >
            {tr('预设提示')} {partial.size}
          </button>
        )}
        {!!fallback.size && (
          <button
            aria-pressed={scope === 'fallback'}
            onClick={() => {
              filter('fallback')
              onSelect(items.findIndex((item) => fallback.has(item.id)))
            }}
          >
            {tr('精度回退')} {fallback.size}
          </button>
        )}
        <span>
          {tr('已写入')} {written.size} / {items.length}
        </span>
      </div>
      <div className="ex-run-items">
        {rows.slice(offset, offset + pageSize).map((i) => {
          const { id, name } = items[i]
          const saved = written.get(id)
          const reason = errors.get(id)
          const writing = running === id
          const filename = saved?.name ?? files[i].name
          const skipped = saved?.warnings && recipeWarnings(saved.warnings)
          const status = skipped ? '已写入' : saved ? '完成' : writing ? '处理中' : reason ? '失败' : '待处理'
          return (
            <button
              key={id}
              aria-current={i === current}
              className={reason ? 'failed' : skipped || saved?.fallback ? 'partial' : writing ? 'writing' : ''}
              title={name + ' → ' + filename + (saved ? ' · ' + saved.folder : '')}
              onClick={() => onSelect(i)}
            >
              <span>{i + 1}</span>
              <span>{filename}</span>
              <b>{tr(status)}</b>
              {reason && <small>{tr(reason)}</small>}
              {skipped && <small>{skipped}</small>}
              {saved?.fallback && <small>{tr('已切换为普通导出 · 8 位 · {0}', tr(saved.fallback))}</small>}
              {saved && saved.folder !== folder && <small>{tr('已写入')} {saved.folder}</small>}
            </button>
          )
        })}
      </div>
      {pages > 1 && (
        <div className="ex-run-pager">
          <button
            aria-label={tr('上一页任务')}
            disabled={shown === 0}
            onClick={() => onSelect(rows[offset - pageSize])}
          >
            <ChevronLeft size={15} />
          </button>
          {shown + 1} / {pages}
          <button
            aria-label={tr('下一页任务')}
            disabled={shown === pages - 1}
            onClick={() => onSelect(rows[offset + pageSize])}
          >
            <ChevronRight size={15} />
          </button>
        </div>
      )}
      <small>
        {look && (
          <>
            {tr(look.protect ? '仅输出套用「{0}」，保留手调，图库不变。' : '仅输出套用「{0}」，图库不变。', presetTitle(look.preset))}
          </>
        )}
        {mixed
          ? tr('已写入的照片保留在先前选择的文件夹。')
          : !look && tr('按开始导出时的修图结果输出。之后的编辑请另行导出。')}
      </small>
    </section>
  )
}
