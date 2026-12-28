import { ChevronLeft, ExternalLink } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { locale, tr } from '../../i18n/index'
import type { DesktopBridge, DiagnosticAction, DiagnosticState } from '../../platform/desktop'

const errors: Record<DiagnosticAction, string> = {
  status: '无法读取日志状态，请重新打开故障诊断。',
  view: '无法读取本地日志，请重试。',
  enable: '无法开启详细日志，请重试。',
  disable: '无法关闭详细日志，请重试。',
  export: '未能保存诊断包，请检查可用空间和目录权限。',
  clear: '未能清除全部日志，请检查本机目录权限。',
  issues: '无法打开 GitHub Issues，请检查默认浏览器设置。',
}

export default function Diagnostics({
  request,
  back,
}: {
  request: NonNullable<DesktopBridge['diagnostics']>
  back: () => void
}) {
  const [state, update] = useState<DiagnosticState>()
  const [preview, show] = useState<DiagnosticState>()
  const [busy, pending] = useState<DiagnosticAction | undefined>('status')
  const [error, warn] = useState('')
  const [message, report] = useState('')
  const [confirming, confirm] = useState(false)
  const clear = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    let active = true
    void request('status').then(
      (value) => {
        if (!active) return
        update(value)
        if (value.result === 'failed') warn(errors.status)
      },
      () => { if (active) warn(errors.status) },
    ).finally(() => { if (active) pending(undefined) })
    return () => { active = false }
  }, [request])

  // Only the local indicator expires here. The main process enforces the deadline.
  const until = state?.verboseUntil ?? 0
  useEffect(() => {
    if (!until) return
    const timer = setTimeout(() => {
      update((s) => s?.verboseUntil === until ? { ...s, verboseUntil: 0 } : s)
    }, Math.max(0, until - Date.now()))
    return () => clearTimeout(timer)
  }, [until])

  function cancelClear() {
    confirm(false)
    clear.current?.focus()
  }
  async function run(action: Exclude<DiagnosticAction, 'status'>) {
    if (busy) return
    pending(action)
    report('')
    warn('')
    if (confirming) cancelClear()
    try {
      const next = await request(action)
      update(next)
      if (next.result === 'failed') warn(errors[action])
      else if (action === 'view') show(next)
      else if (action === 'clear') {
        show(undefined)
        report('已清除本地日志。')
      } else if (action === 'export') {
        if (next.result === 'saved') report('诊断包已保存。')
        else if (next.result === 'canceled') report('已取消导出诊断包。')
        else warn(errors.export)
      }
    } catch {
      warn(errors[action])
    } finally {
      pending(undefined)
    }
  }

  return (
    <section
      className="is-diagnostics"
      aria-label={tr('故障诊断')}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        if (confirming) cancelClear()
        else back()
      }}
    >
      <div className="is-diag-head">
        <h3>{tr('故障诊断')}</h3>
        <button autoFocus onClick={back}>
          <ChevronLeft size={15} /> {tr('返回高级设置')}
        </button>
      </div>
      <p>{tr('关键日志默认保存在本机，不会自动上传。')}</p>
      {state?.degraded && (
        <p role="alert">{tr('本地日志可能不完整，请检查可用空间和目录权限。')}</p>
      )}
      <div className="is-diag-detail">
        <label>
          <input
            type="checkbox"
            checked={!!until}
            disabled={!state}
            aria-disabled={!!busy}
            onChange={() => void run(until ? 'disable' : 'enable')}
          />
          {tr('详细日志（15 分钟）')}
        </label>
        <p>
          {until
            ? tr('将在 {0} 或重启后关闭。', new Date(until).toLocaleTimeString(locale()))
            : tr('到期或重启后自动关闭。')}
        </p>
      </div>
      <div className="is-diag-actions">
        <button aria-disabled={!!busy} onClick={() => void run('view')}>
          {tr(preview ? '刷新日志' : '查看最近日志')}
        </button>
        <button className="primary" aria-disabled={!!busy} onClick={() => void run('export')}>
          {tr('导出诊断包（ZIP）')}
        </button>
        <button
          ref={clear}
          aria-expanded={confirming}
          aria-disabled={!!busy}
          onClick={() => {
            if (busy) return
            report('')
            warn('')
            confirm(!confirming)
          }}
        >
          {tr('清除本地日志')}
        </button>
      </div>
      {confirming && (
        <div className="is-diag-confirm" role="group" aria-label={tr('清除本地日志')}>
          <p>{tr('清除本机的所有诊断日志？此操作无法撤销，已导出的诊断包会保留。')}</p>
          <div className="is-diag-actions">
            <button autoFocus onClick={cancelClear}>{tr('取消')}</button>
            <button onClick={() => void run('clear')}>{tr('确认清除')}</button>
          </div>
        </div>
      )}
      {error && <p role="alert">{tr(error)}</p>}
      <p role="status">{tr(busy === 'export' ? '正在导出诊断包…' : message)}</p>
      {preview && (
        <div className="is-diag-preview" tabIndex={0} role="region" aria-label={tr('日志预览')}>
          <h4>{tr('设备摘要')}</h4>
          <pre>{preview.summary?.join('\n')}</pre>
          <h4>{tr('最近事件')}</h4>
          <p>{tr('最多显示 100 条脱敏记录。请导出诊断包查看完整报告。')}</p>
          <pre>{preview.events?.join('\n') || tr('暂无日志。')}</pre>
        </div>
      )}
      <div className="is-diag-share">
        <button aria-disabled={!!busy} onClick={() => void run('issues')}>
          {tr('打开 GitHub Issues')} <ExternalLink size={14} />
        </button>
        <p>{tr('将在浏览器中联网打开公开页面，不会自动发送报告。分享前请检查诊断包内容。')}</p>
      </div>
    </section>
  )
}
