import { useState } from 'react'
import { Check, Download, LoaderCircle, Pause, RotateCw } from 'lucide-react'
import { tr } from '../../i18n/index'
import { installModels, manageModel, type ModelLibrary } from '../../platform/models'
import type { ModelId } from '../../platform/modelTypes'
import { planProgress } from './downloadPlan'
import './quickDownload.css'

export function bytes(count: number) {
  return count < 1024 * 1024 ? Math.round(count / 1024) + ' KiB' : (count / 1048576).toFixed(1) + ' MiB'
}

export default function QuickDownload({
  library,
  ids,
  recommended,
  customize,
  dismiss,
}: {
  library: ModelLibrary
  ids: ModelId[]
  recommended?: boolean
  customize: () => void
  dismiss?: () => void
}) {
  const [starting, start] = useState(false)
  const [stopping, stop] = useState(false)
  const plan = planProgress(library.catalog, ids, library.state)
  const { items, missing, active, failed, pending, total, saved, received } = plan
  const transferring = active.length > 0
  const complete = !missing.length
  const current = active.find(({ id }) => library.state[id]?.state !== 'queued')
  const action = failed.length
    ? '重试下载'
    : saved
      ? '继续下载'
      : recommended
        ? '下载推荐模型'
        : '下载所需模型'
  if (!library.loaded) return <p role="status">{tr('正在读取模型库')}</p>
  if (!items.length) return <p role="alert">{tr(library.error || '模型清单不可用，请重新打开软件。')}</p>
  async function download() {
    if (starting || transferring || complete) return
    start(true)
    try {
      await installModels(missing.map(({ id }) => id))
    } finally {
      start(false)
    }
  }
  async function cancel() {
    stop(true)
    try {
      // Remove queued entries before interrupting the current transfer.
      await Promise.all(
        [...active]
          .sort(
            (a, b) =>
              Number(library.state[b.id]?.state === 'queued') -
              Number(library.state[a.id]?.state === 'queued'),
          )
          .map(({ id }) => manageModel(id, 'cancel')),
      )
    } finally {
      stop(false)
    }
  }
  return (
    <section className="mc-quick">
      <div className="mc-quick-heading">
        <strong>
          {recommended
            ? tr(library.recommendation?.tier === 'light' ? '推荐 · 轻量' : '推荐 · 标准')
            : tr('此功能需要的模型')}
        </strong>
        <small>{tr('已安装 {0} / {1}', items.length - missing.length, items.length)}</small>
      </div>
      {recommended && <p>{tr('根据本机内存选择常用模型，优先复用已安装版本。可随时在高级设置中调整。')}</p>}
      <ul>
        {items.map(({ id, name, bytes: size }) => {
          const state = library.state[id]
          const ready = state?.state === 'ready'
          return (
            <li key={id} data-model={id}>
              <span>{tr(name)}</span>
              <small>
                {ready ? (
                  <>
                    <Check size={13} /> {tr('已安装')}
                  </>
                ) : state?.state === 'checking' ? (
                  tr('校验中')
                ) : state?.state === 'queued' ? (
                  tr('排队中')
                ) : state?.state === 'error' ? (
                  tr('未完成')
                ) : state?.received ? (
                  bytes(state.received) + ' / ' + bytes(size)
                ) : (
                  bytes(size)
                )}
              </small>
            </li>
          )
        })}
      </ul>
      {transferring && (
        <div className="mc-quick-transfer">
          <progress aria-label={tr('下载进度')} value={received} max={total} />
          <span>
            {bytes(received)} / {bytes(total)}
          </span>
        </div>
      )}
      <p role="status">
        {complete
          ? tr('模型已就绪，回到工作区即可使用。')
          : transferring
            ? tr('关闭窗口后下载继续。可取消任务并保留已下载的部分。')
            : tr('确认后联网下载并校验。照片留在本机，跳过不影响基础修图。')}
        {current && ' ' + tr(current.name)}
      </p>
      {saved > 0 && !transferring && (
        <p>{tr('已保留 {0}。若来源不支持续传，将重新下载该文件。', bytes(saved))}</p>
      )}
      {(library.error || failed.length > 0) && (
        <p role="alert">
          {tr(
            library.error ||
              library.state[failed[0]?.id]?.error ||
              '下载失败可续传，或导入与校验值相符的本地文件。',
          )}
          {failed.length > 0 && ' ' + tr('可在「自定义或导入」中选择系统代理或导入本地文件。')}
        </p>
      )}
      <div className="mc-quick-actions">
        <button type="button" onClick={customize}>
          {tr('自定义或导入')}
        </button>
        {dismiss && (
          <button type="button" onClick={dismiss}>
            {tr(complete || transferring ? '返回工作区' : '暂不下载')}
          </button>
        )}
        {transferring ? (
          <button type="button" disabled={stopping} onClick={() => void cancel()}>
            <Pause size={14} />
            {tr('取消下载')}
          </button>
        ) : (
          !complete && (
            <button
              type="button"
              className="primary"
              disabled={starting || stopping}
              onClick={() => void download()}
            >
              {starting ? (
                <LoaderCircle className="mc-spin" size={15} />
              ) : failed.length ? (
                <RotateCw size={15} />
              ) : (
                <Download size={15} />
              )}
              {tr(action)} · {bytes(pending)}
            </button>
          )
        )}
      </div>
    </section>
  )
}
