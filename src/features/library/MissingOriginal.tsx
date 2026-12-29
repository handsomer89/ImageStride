import { usePendingEdit } from '../../app/pendingEdit'
import { locale, tr } from '../../i18n/index'
import { useState } from 'react'
import type { Photo } from '../../core/model'
import { desktop } from '../../platform/desktop'
import { flush } from '../../platform/storage'
import { isThumbnailURL } from '../../../desktop/thumbnail-url.mjs'
import './missingOriginal.css'

type Props = { photo: Photo; refresh: () => void; notify: (message: string) => void }

export function MissingOriginal({ photo, refresh, notify }: Props) {
  const [pending, setPending] = useState(false)
  usePendingEdit(pending)
  const [problem, setProblem] = useState('')
  const canLocate = desktop && photo.sample === undefined
  const source = (photo.copyOf && photo.sourceName?.split(/[\\/]/).pop()) || photo.name
  async function locate(folder = false) {
    if (!desktop || pending) return
    setProblem('')
    setPending(true)
    try {
      // Ensure the active project, including copies, is already in SQLite.
      await flush()
      const result = await desktop.locate(photo.id, folder)
      if (result.status === 'cancelled') return
      if (result.status === 'failed') {
        setProblem(result.message)
        return
      }
      const extra = result.photos - result.originals
      const note = [
        tr('已找回 {0} 张原片', result.originals),
        extra ? tr('同步恢复 {0} 个关联记录', extra) : '',
        result.skipped ? tr('跳过 {0} 张', result.skipped) : '',
        result.verified ? '' : tr('旧记录无法核对内容，请检查画面'),
      ].filter(Boolean)
      notify(note.join(locale() === 'zh-CN' ? '，' : ', '))
      refresh()
    } catch {
      setProblem('无法保存新的位置。请检查磁盘和文件权限后重试。')
    } finally {
      setPending(false)
    }
  }
  return (
    <section className="missing-original" aria-labelledby="missing-heading" aria-busy={pending}>
      {(photo.thumb?.startsWith('data:image/') || isThumbnailURL(photo.thumb)) && (
        <img src={photo.thumb} alt={tr('图库缩略图')} />
      )}
      <h2 id="missing-heading">{tr('原片缺失')}</h2>
      <b title={source}>{source}</b>
      <p>{canLocate ? tr('请接回存储设备，或选择文件的新位置。已有调整会保留。') : tr('请检查文件是否仍然可用。')}</p>
      {problem && <p role="alert">{tr(problem)}</p>}
      <div>
        <button disabled={pending} onClick={refresh}>
          {tr('重新读取')}
        </button>
        {canLocate && (
          <>
            <button disabled={pending} onClick={() => locate(true)}>
              {tr('定位文件夹')}
            </button>
            <button className="primary" disabled={pending} onClick={() => locate()}>
              {pending ? tr('正在核对…') : tr('重新定位')}
            </button>
          </>
        )}
      </div>
    </section>
  )
}
