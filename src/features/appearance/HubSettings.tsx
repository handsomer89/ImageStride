import { tr } from '../../i18n/index'
import { useEffect, useState, type FormEvent } from 'react'
import { Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react'
import { hubSources, type HubChange, type HubSource, type HubSources } from '../../core/hubSources'
import { messageOf } from '../generation/GenerationModels'
import './hubSettings.css'

const kinds = ['preset', 'workflow'] as const
const names = { preset: '预设', workflow: '工作流' }
type Editor = { edit?: HubSource } | { remove: HubSource }

export default function HubSettings() {
  const [data, update] = useState<HubSources>()
  const [editor, open] = useState<Editor>()
  const [stats, setStats] = useState('')
  const [busy, pending] = useState(false)
  const [error, warn] = useState('')
  useEffect(() => {
    let live = true
    hubSources().then(
      (sources) => live && update(sources),
      (e) => live && warn(messageOf(e)),
    )
    return () => {
      live = false
    }
  }, [])

  function show(next?: Editor) {
    warn('')
    setStats(next && 'edit' in next ? (next.edit?.stats ?? '') : '')
    open(next)
  }
  async function change(request?: HubChange) {
    if (busy) return
    pending(true)
    warn('')
    try {
      update(await hubSources(request))
      show()
    } catch (e) {
      warn(messageOf(e))
    } finally {
      pending(false)
    }
  }
  if (!data)
    return error ? (
      <div role="alert">
        {tr(error)} <button onClick={() => void change()}>{tr('重试')}</button>
      </div>
    ) : (
      <p role="status">{tr('正在读取共享库来源…')}</p>
    )

  const { sources, active } = data
  const source = editor && 'edit' in editor ? editor.edit : undefined
  const official = !!source?.official
  const defaultStats = sources.find((s) => s.id === 'cloudflare' && s.official)?.url
  const current = kinds.filter((kind) => active[kind] === source?.id)
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const endpoint = stats.trim() || undefined
    if (source?.official && source.id === 'cloudflare') {
      // Editing statistics on an inactive mirror must not change either selection.
      void change({ action: 'save', id: source.id, stats: endpoint })
      return
    }
    const fields = new FormData(event.currentTarget)
    const field = (key: string) => String(fields.get(key) ?? '').trim()
    void change({
      action: 'save',
      kind: field('kind') === 'workflow' ? 'workflow' : 'preset',
      id: source?.id,
      name: field('name'),
      url: field('url'),
      stats: endpoint,
    })
  }
  return (
    <fieldset className="is-hub-settings" aria-label={tr('共享库来源')} disabled={busy}>
      {!editor ? (
        <>
          {kinds.map((kind) => (
            <div className="ih-choice" key={kind}>
              <label>
                {tr('{0}来源', tr(names[kind]))}
                <select
                  value={active[kind]}
                  onChange={(e) => void change({ action: 'activate', kind, id: e.target.value })}
                >
                  {sources.map((s) => (
                    <option key={s.id} value={s.id} title={s.url}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
              <button
                aria-label={tr('恢复{0}默认源', tr(names[kind]))}
                disabled={active[kind] === 'cloudflare'}
                onClick={() => void change({ action: 'reset', kind })}
              >
                <RotateCcw size={13} /> {tr('恢复默认源')}
              </button>
            </div>
          ))}
          <div className="ih-row ih-title">
            <strong>{tr('已保存的来源')}</strong>
            <button onClick={() => show({})}>
              <Plus size={14} /> {tr('新增来源')}
            </button>
          </div>
          {sources.map((s) => (
            <div key={s.id} className="ih-row">
              <div className="ih-description">
                <b title={s.name}>{s.name}</b>
                {s.id === 'official' ? (
                  <span>{tr('官方')}</span>
                ) : (
                  <span>
                    {s.official && tr('官方 · ')}
                    {s.stats ? tr('已启用统计') : tr('仅本机排名')}
                  </span>
                )}
                <small title={s.url}>{s.url}</small>
              </div>
              {s.id !== 'official' && (
                <button
                  aria-label={tr('编辑来源「{0}」', s.name)}
                  title={s.official ? tr('编辑统计服务地址') : tr('编辑来源')}
                  onClick={() => show({ edit: s })}
                >
                  <Pencil size={14} />
                </button>
              )}
              {!s.official && (
                <button
                  aria-label={tr('删除来源「{0}」', s.name)}
                  title={tr('删除来源')}
                  onClick={() => show({ remove: s })}
                >
                  <Trash2 size={14} />
                </button>
              )}
            </div>
          ))}
        </>
      ) : 'remove' in editor ? (
        <>
          <strong>{tr('删除来源「{0}」？', editor.remove.name)}</strong>
          <p>{tr('使用它的共享库将切回 Cloudflare。已下载的内容和收藏都会保留。')}</p>
          <div className="ih-actions">
            <button autoFocus onClick={() => show()}>
              {tr('取消')}
            </button>
            <button onClick={() => void change({ action: 'remove', id: editor.remove.id })}>{tr('确认删除')}</button>
          </div>
        </>
      ) : (
        <form onSubmit={save} autoComplete="off">
          <strong>{official ? tr('官方来源 · 统计设置') : source ? tr('编辑来源') : tr('新增来源')}</strong>
          <label>
            {tr('来源名称')}
            <input
              name="name"
              required
              maxLength={64}
              readOnly={official}
              autoFocus={!official}
              defaultValue={source?.name}
            />
          </label>
          <label>
            {tr('来源地址')}
            <input
              name="url"
              type="url"
              required
              maxLength={2048}
              spellCheck={false}
              readOnly={official}
              defaultValue={source?.url}
              placeholder="https://github.com/owner/repo"
            />
          </label>
          {!official && (
            <>
              <p>{tr('填写 GitHub 或 Gitee 仓库地址，或符合共享库目录规范的 HTTPS 根地址。')}</p>
              <label>
                {tr('保存后启用')}
                <select name="kind" defaultValue={current[0] ?? 'preset'}>
                  {kinds.map((kind) => (
                    <option key={kind} value={kind}>
                      {tr('{0}共享库', tr(names[kind]))}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          {current.length > 1 && <p>{tr('两个共享库都在使用此来源，修改会同时生效。')}</p>}
          <details
            open={official || !!source?.stats}
            onToggle={(event) => {
              if (event.currentTarget.open)
                event.currentTarget.closest('form')?.scrollIntoView({ block: 'nearest' })
            }}
          >
            <summary>{tr('高级 · 统计服务')}</summary>
            <div className="ih-row">
              <label>
                {tr('统计服务地址')}
                <input
                  name="stats"
                  type="url"
                  maxLength={2048}
                  spellCheck={false}
                  value={stats}
                  onChange={(e) => setStats(e.target.value)}
                  placeholder={tr('HTTPS Worker 根地址（选填）')}
                />
              </label>
              <button
                type="button"
                aria-label={tr('清空统计服务地址')}
                disabled={!stats}
                onClick={() => setStats('')}
              >
                {tr('清空')}
              </button>
              {official && defaultStats && (
                <button
                  type="button"
                  aria-label={tr('恢复官方统计地址')}
                  title={tr('恢复官方统计地址 · {0}', defaultStats)}
                  disabled={stats === defaultStats}
                  onClick={() => setStats(defaultStats)}
                >
                  <RotateCcw size={13} /> {tr('恢复官方统计地址')}
                </button>
              )}
            </div>
            <p>
              {tr('留空只在本机排名。启用后仅发送每个来源独立的匿名随机标识、条目标识和下载、点赞、评分记录，不发送照片或提示词。')}
            </p>
          </details>
          <div className="ih-actions">
            <button type="button" onClick={() => show()}>
              {tr('取消')}
            </button>
            <button type="submit" className="primary">
              {official ? tr('保存统计设置') : tr('保存并启用')}
            </button>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" ref={(node) => node?.scrollIntoView({ block: 'nearest' })}>
          {tr(error)}
        </p>
      )}
    </fieldset>
  )
}
