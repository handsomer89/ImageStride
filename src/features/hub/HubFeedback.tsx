import { useEffect, useRef, useState } from 'react'
import { Download, Heart, Star, X } from 'lucide-react'
import type { HubEntry, HubKind } from '../../core/hub'
import { hubStats, type HubRating, type HubStats } from '../../core/hubSources'

export type Order = 'default' | 'downloads' | 'likes' | 'rating'
type Vote = { action: 'like'; value: boolean } | { action: 'rate'; value: number }
type Ranking = { stats?: HubStats; applyVote: (stats: HubStats) => void }
type Snapshot = {
  source: string
  page?: string
  applyVote?: Ranking['applyVote']
  stats?: HubStats
  pending?: boolean
  error?: string
}
const empty: HubRating = { downloads: 0, likes: 0, ratingCount: 0, ratingSum: 0, liked: false, myRating: 0 }
const rating = (stats: HubStats, entry: HubEntry) => stats.rows[entry.id + '.' + entry.version] ?? empty
const average = (r: HubRating) => (r.ratingCount ? r.ratingSum / r.ratingCount : -1)
const score = (r: HubRating) => (r.ratingCount ? average(r).toFixed(1) : '—')

export function rankEntries(rows: HubEntry[], order: Order, stats?: HubStats) {
  if (!stats || order === 'default') return rows
  const metric = (r: HubRating) => (order === 'rating' ? average(r) : r[order])
  // Retain the source's order when scores tie. Unrated items sort last.
  return [...rows].sort((a, b) => metric(rating(stats, b)) - metric(rating(stats, a)))
}

export function RowMetric({ entry, order, stats }: { entry: HubEntry; order: Order; stats: HubStats }) {
  if (order === 'default') return null
  const row = rating(stats, entry)
  const Icon = order === 'downloads' ? Download : order === 'likes' ? Heart : Star
  return (
    <small className="hub-metric">
      <Icon size={12} />
      {order === 'rating' ? score(row) : row[order]}
    </small>
  )
}

// Stats are optional. Never let a delayed response from one source affect
// the next source, or replace an acknowledged vote with an older snapshot.
export function useHubFeedback(kind: HubKind, source?: string, keys?: string[], ranking?: Ranking) {
  const [snapshot, save] = useState<Snapshot>()
  const [revision, retry] = useState(0)
  const request = useRef(0)
  // IDs cannot contain commas. The stable page key avoids reloading votes
  // for every focus move within a page or when more rows are appended.
  const page = keys?.join(',')
  const applyVote = ranking?.applyVote
  const current =
    snapshot?.source === source && snapshot?.page === page && snapshot?.applyVote === applyVote
      ? snapshot
      : undefined
  const stats = ranking?.stats ?? current?.stats
  useEffect(() => {
    if (!source || kind === 'model' || applyVote) {
      save(undefined)
      return () => {
        request.current++
      }
    }
    const id = ++request.current
    save({ source, page, pending: true })
    const timer = window.setTimeout(
      async () => {
        try {
          const stats = await hubStats({
            action: 'list',
            kind,
            source,
            ...(page ? { keys: page.split(',') } : {}),
          })
          if (request.current === id) save({ source, page, stats })
        } catch {
          if (request.current === id) save({ source, page, error: '统计暂不可用，仍可下载。' })
        }
      },
      page ? 100 : 0,
    )
    return () => {
      window.clearTimeout(timer)
      request.current++
    }
  }, [source, kind, revision, page, applyVote])

  async function vote(entry: HubEntry, change: Vote) {
    if (!source || kind === 'model' || current?.pending || !stats) return
    const id = ++request.current
    save({ source, page, applyVote, stats, pending: true })
    try {
      const result = await hubStats({ kind, source, id: entry.id, version: entry.version, ...change })
      if (request.current !== id) return
      if (applyVote) {
        applyVote(result)
        save(undefined)
        return
      }
      // A vote may return only the changed item. Never combine fallback
      // counts from the local installation with community counts.
      const rows = result.mode === stats.mode ? { ...stats.rows, ...result.rows } : result.rows
      save({ source, page, stats: { ...result, rows } })
    } catch {
      if (request.current === id) save({ source, page, applyVote, stats, error: '操作未保存，请重试。' })
    }
  }
  return { ...current, stats, vote, refresh: () => retry((n) => n + 1) }
}

export function HubFeedback({
  entry,
  feedback,
  disabled,
  keepSelected,
}: {
  entry: HubEntry
  feedback: ReturnType<typeof useHubFeedback>
  disabled: boolean
  keepSelected: () => void
}) {
  const { stats, error, pending } = feedback
  if (!stats)
    return (
      <div className="hub-feedback" role="status">
        {error ?? '正在读取统计…'}
        {error && <button onClick={feedback.refresh}>重试统计</button>}
      </div>
    )
  const row = rating(stats, entry)
  const community = stats.mode === 'community'
  function vote(change: Vote) {
    keepSelected()
    void feedback.vote(entry, change)
  }
  const reset = () => vote({ action: 'rate', value: 0 })
  return (
    <>
      <div className="hub-feedback" role="group" aria-label="下载与评价" aria-busy={pending}>
        <small title={community ? '统计此来源的社区数据' : '仅统计本机的下载、点赞与评分'}>
          {community ? '社区统计' : '本机统计'}
        </small>
        <span
          className="hub-downloads"
          aria-label={'下载 ' + row.downloads + ' 次'}
          title="同一安装对同一版本只计一次成功下载"
        >
          <Download size={14} /> {row.downloads}
        </span>
        <button
          className="hub-like"
          disabled={disabled || pending}
          aria-label={row.liked ? '取消点赞' : '点赞'}
          aria-description={row.likes + ' 次点赞'}
          title={row.liked ? '取消点赞' : '点赞'}
          aria-pressed={row.liked}
          onClick={() => vote({ action: 'like', value: !row.liked })}
        >
          <Heart size={14} fill={row.liked ? 'currentColor' : 'none'} /> {row.likes}
        </button>
        <div className="hub-stars" role="group" aria-label="我的评分">
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              disabled={disabled || pending}
              aria-pressed={row.myRating === n}
              aria-label={n + ' 星'}
              title={row.myRating === n ? '撤销评分' : '评 ' + n + ' 星'}
              onClick={row.myRating === n ? reset : () => vote({ action: 'rate', value: n })}
            >
              <Star size={15} fill={row.myRating >= n ? 'currentColor' : 'none'} />
            </button>
          ))}
          {row.myRating > 0 && (
            <button aria-label="撤销评分" title="撤销评分" disabled={disabled || pending} onClick={reset}>
              <X size={13} />
            </button>
          )}
        </div>
        <small className="hub-score">
          {row.ratingCount ? score(row) + ' 分 · ' + row.ratingCount + ' 次评分' : '暂无评分'}
        </small>
      </div>
      {(error || stats.warning) && (
        <div role="status" className="hub-feedback-note">
          {error || stats.warning}
        </div>
      )}
    </>
  )
}
