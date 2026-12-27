import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  fetchPreview,
  hubCode,
  loadHubRank,
  type HubEntry,
  type HubPaging,
  type loadHub,
} from '../../core/hub'
import type { HubStats } from '../../core/hubSources'
import type { PresetPreview } from '../../core/presets/preview'
import type { Order } from './HubFeedback'

type Catalog = Awaited<ReturnType<typeof loadHub>>
type Batch = { owner: HubPaging; rows: HubEntry[]; pending?: boolean; error?: string }
const empty: HubEntry[] = []
const reason = (error: unknown) => (error instanceof Error ? error.message : '暂时无法读取数据。')

// Browsing and searching have separate data sets. The search table contains
// metadata for every version, but it is not an authority for asset digests.
export function useHubPages(catalog: Catalog | undefined, lookup: boolean) {
  const paging = catalog?.paging
  const [pages, update] = useState<Batch>()
  const [index, store] = useState<Batch>()
  const current = useRef<HubPaging | undefined>(undefined)
  const pending = useRef<HubPaging | undefined>(undefined)
  const batch = pages?.owner === paging ? pages : undefined
  const table = index?.owner === paging ? index : undefined
  const loaded = batch?.rows ?? catalog?.entries ?? empty
  const searching = !!paging && lookup
  const more = !!paging && !searching && loaded.length < paging.total

  useLayoutEffect(() => {
    current.current = paging
    return () => {
      current.current = undefined
      pending.current = undefined
    }
  }, [paging])

  useEffect(() => {
    if (!paging || !searching || table) return
    const timer = window.setTimeout(async () => {
      store({ owner: paging, rows: empty, pending: true })
      try {
        const rows = await paging.search()
        if (current.current === paging) store({ owner: paging, rows })
      } catch (e) {
        if (current.current === paging) store({ owner: paging, rows: empty, error: reason(e) })
      }
    }, 100)
    return () => window.clearTimeout(timer)
  }, [paging, searching, table])

  async function next() {
    if (!paging || !more || pending.current === paging || current.current !== paging) return
    pending.current = paging
    update({ owner: paging, rows: loaded, pending: true })
    try {
      const rows = await paging.page(Math.floor(loaded.length / paging.pageSize))
      if (current.current !== paging) return
      if (rows.length !== Math.min(paging.pageSize, paging.total - loaded.length))
        throw Error('共享库分页不完整，请刷新目录。')
      update({ owner: paging, rows: loaded.concat(rows) })
    } catch (e) {
      if (current.current === paging) update({ owner: paging, rows: loaded, error: reason(e) })
    } finally {
      if (pending.current === paging) pending.current = undefined
    }
  }
  return {
    rows: searching ? (table?.rows ?? empty) : loaded,
    total: paging && !searching ? paging.total : undefined,
    detail: searching ? paging : undefined,
    searchPending: searching && (!table || table.pending),
    searchError: searching ? table?.error : undefined,
    retry: () => store(undefined),
    more,
    next,
    pagePending: more && !!batch?.pending,
    pageError: more ? batch?.error : undefined,
  }
}

type RankQuery = { paging: HubPaging; order: Exclude<Order, 'default'>; filter?: HubEntry[] }
type RankPage = {
  owner: RankQuery
  rows: HubEntry[]
  stats?: HubStats
  cursor?: string
  pending?: boolean
  error?: string
}

function mergeStats(prev: HubStats | undefined, next: HubStats) {
  if (prev?.mode !== next.mode) return next
  return { ...next, rows: { ...prev.rows, ...next.rows } }
}

// Community rankings have their own cursor and carry complete entries and
// scores together. Do not substitute a local full-catalog sort on failure.
export function useHubRank(paging: HubPaging | undefined, order: Order, filter?: HubEntry[]) {
  const query = useMemo<RankQuery | undefined>(
    () => (paging && order !== 'default' ? { paging, order, filter } : undefined),
    [paging, order, filter],
  )
  const [page, update] = useState<RankPage>()
  const current = page?.owner === query ? page : undefined
  const active = useRef<RankQuery | undefined>(undefined)
  const pending = useRef(false)
  const enabled = !!query && (filter?.length ?? query.paging.total) > 0
  useLayoutEffect(() => {
    active.current = query
    return () => {
      pending.current = false
      active.current = undefined
    }
  }, [query])

  const load = useCallback(
    async (after?: string) => {
      if (!query || pending.current || query !== active.current) return
      pending.current = true
      update((old) =>
        old?.owner === query
          ? { ...old, pending: true, error: undefined }
          : { owner: query, rows: empty, pending: true },
      )
      try {
        const { entries, stats, next } = await loadHubRank(query.paging, query.order, query.filter, after)
        if (active.current !== query) return
        if (next && next === after) throw Error('排行榜分页没有更新，请重试。')
        update((old) => {
          if (old?.owner !== query) return old
          const shown = new Set(old.rows.map((e) => e.id))
          const rows = old.rows.concat(entries.filter((e) => !shown.has(e.id)))
          return { owner: query, rows, cursor: next, stats: mergeStats(old.stats, stats) }
        })
      } catch (e) {
        if (active.current === query) update((old) => old && { ...old, pending: false, error: reason(e) })
      } finally {
        if (active.current === query) pending.current = false
      }
    },
    [query],
  )
  useEffect(() => {
    if (!enabled) return
    const timer = window.setTimeout(() => void load(), filter ? 140 : 0)
    return () => window.clearTimeout(timer)
  }, [load, enabled, filter])

  const applyVote = useCallback(
    (stats: HubStats) => {
      update((old) => (old && old.owner === query ? { ...old, stats: mergeStats(old.stats, stats) } : old))
    },
    [query],
  )
  if (!query) return
  const more = !!current?.cursor
  return {
    rows: current?.rows ?? empty,
    total: filter?.length ?? query.paging.total,
    stats: current?.stats,
    applyVote,
    pending: enabled && !more && (!current || current.pending),
    error: !more ? current?.error : undefined,
    retry: () => load(),
    more,
    next: () => load(current?.cursor),
    pagePending: more && !!current?.pending,
    pageError: more ? current?.error : undefined,
  }
}

function selectedAsset(entry: HubEntry, paging?: HubPaging) {
  let details: Promise<HubEntry> | undefined
  let picture: Promise<PresetPreview | undefined> | undefined
  let pair: PresetPreview | undefined
  function resolve() {
    if (!paging) return Promise.resolve(entry)
    return (details ??= paging.detail(entry).then((item) => {
      if (item.source !== entry.source || hubCode(item) !== hubCode(entry))
        throw Error('资源与目录不一致，请刷新后重试。')
      return item
    }))
  }
  function preview(item: HubEntry) {
    return (picture ??= fetchPreview(item).then((result) => (pair = result)))
  }
  async function downloadPreview(item: HubEntry) {
    if (!item.previewSha256 || pair) return pair
    // Reuse an in-flight comparison. A failed or stalled preview is optional.
    let timer: number | undefined
    const timeout = new Promise<undefined>((finish) => {
      timer = window.setTimeout(() => finish(undefined), 1000)
    })
    try {
      return await Promise.race([preview(item), timeout])
    } catch {
      return undefined
    } finally {
      window.clearTimeout(timer)
    }
  }
  return {
    resolve,
    preview,
    downloadPreview,
    get pair() {
      return pair
    },
  }
}

type Asset = ReturnType<typeof selectedAsset>
export function useHubAsset(entry: HubEntry | undefined, paging: HubPaging | undefined, pause: boolean) {
  const [retry, reload] = useState(0)
  const asset = useMemo(() => entry && selectedAsset(entry, paging), [entry, paging, retry])
  const [finished, done] = useState<{ asset: Asset; error?: string }>()
  const result = asset === finished?.asset ? finished : undefined
  const waiting = !!asset && !!(paging || entry?.previewSha256) && !result
  useEffect(() => {
    if (!asset || pause || !waiting) return
    let live = true
    // Arrow keys and typing may cross many rows before a selection settles.
    const timer = window.setTimeout(async () => {
      try {
        const item = await asset.resolve()
        if (!live) return
        if (item.previewSha256) await asset.preview(item)
        if (live) done({ asset })
      } catch (e) {
        if (live) done({ asset, error: reason(e) })
      }
    }, 130)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [asset, pause, waiting])
  return { asset, waiting, error: result?.error, retry: () => reload((n) => n + 1) }
}
