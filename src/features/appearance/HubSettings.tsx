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
        {error} <button onClick={() => void change()}>重试</button>
      </div>
    ) : (
      <p role="status">正在读取共享库来源…</p>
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
    <fieldset className="is-hub-settings" aria-label="共享库来源" disabled={busy}>
      {!editor ? (
        <>
          {kinds.map((kind) => (
            <div className="ih-choice" key={kind}>
              <label>
                {names[kind]}来源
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
                aria-label={'恢复' + names[kind] + '默认源'}
                disabled={active[kind] === 'cloudflare'}
                onClick={() => void change({ action: 'reset', kind })}
              >
                <RotateCcw size={13} /> 恢复默认源
              </button>
            </div>
          ))}
          <div className="ih-row ih-title">
            <strong>已保存的来源</strong>
            <button onClick={() => show({})}>
              <Plus size={14} /> 新增来源
            </button>
          </div>
          {sources.map((s) => (
            <div key={s.id} className="ih-row">
              <div className="ih-description">
                <b title={s.name}>{s.name}</b>
                {s.id === 'official' ? (
                  <span>官方</span>
                ) : (
                  <span>
                    {s.official && '官方 · '}
                    {s.stats ? '已启用统计' : '仅本机排名'}
                  </span>
                )}
                <small title={s.url}>{s.url}</small>
              </div>
              {s.id !== 'official' && (
                <button
                  aria-label={'编辑来源「' + s.name + '」'}
                  title={s.official ? '编辑统计服务地址' : '编辑来源'}
                  onClick={() => show({ edit: s })}
                >
                  <Pencil size={14} />
                </button>
              )}
              {!s.official && (
                <button
                  aria-label={'删除来源「' + s.name + '」'}
                  title="删除来源"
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
          <strong>删除来源「{editor.remove.name}」？</strong>
          <p>使用它的共享库将切回 Cloudflare。已下载的内容和收藏都会保留。</p>
          <div className="ih-actions">
            <button autoFocus onClick={() => show()}>
              取消
            </button>
            <button onClick={() => void change({ action: 'remove', id: editor.remove.id })}>确认删除</button>
          </div>
        </>
      ) : (
        <form onSubmit={save} autoComplete="off">
          <strong>{official ? '官方来源 · 统计设置' : source ? '编辑来源' : '新增来源'}</strong>
          <label>
            来源名称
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
            来源地址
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
              <p>填写 GitHub 或 Gitee 仓库地址，或符合共享库目录规范的 HTTPS 根地址。</p>
              <label>
                保存后启用
                <select name="kind" defaultValue={current[0] ?? 'preset'}>
                  {kinds.map((kind) => (
                    <option key={kind} value={kind}>
                      {names[kind]}共享库
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          {current.length > 1 && <p>两个共享库都在使用此来源，修改会同时生效。</p>}
          <details
            open={official || !!source?.stats}
            onToggle={(event) => {
              if (event.currentTarget.open)
                event.currentTarget.closest('form')?.scrollIntoView({ block: 'nearest' })
            }}
          >
            <summary>高级 · 统计服务</summary>
            <div className="ih-row">
              <label>
                统计服务地址
                <input
                  name="stats"
                  type="url"
                  maxLength={2048}
                  spellCheck={false}
                  value={stats}
                  onChange={(e) => setStats(e.target.value)}
                  placeholder="HTTPS Worker 根地址（选填）"
                />
              </label>
              <button
                type="button"
                aria-label="清空统计服务地址"
                disabled={!stats}
                onClick={() => setStats('')}
              >
                清空
              </button>
              {official && defaultStats && (
                <button
                  type="button"
                  aria-label="恢复官方统计地址"
                  title={'恢复官方统计地址 · ' + defaultStats}
                  disabled={stats === defaultStats}
                  onClick={() => setStats(defaultStats)}
                >
                  <RotateCcw size={13} /> 恢复官方统计地址
                </button>
              )}
            </div>
            <p>
              留空只在本机排名。启用后仅发送每个来源独立的匿名随机标识、条目标识和下载、点赞、评分记录，不发送照片或提示词。
            </p>
          </details>
          <div className="ih-actions">
            <button type="button" onClick={() => show()}>
              取消
            </button>
            <button type="submit" className="primary">
              {official ? '保存统计设置' : '保存并启用'}
            </button>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" ref={(node) => node?.scrollIntoView({ block: 'nearest' })}>
          {error}
        </p>
      )}
    </fieldset>
  )
}
