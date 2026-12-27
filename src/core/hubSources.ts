import type { HubEntry, HubKind } from './hub.ts'
import type { DesktopBridge } from '../platform/desktop.ts'
import endpoints from '../../desktop/hub-endpoint.json' with { type: 'json' }

export type RankedKind = 'preset' | 'workflow'
export type HubSource = { id: string; name: string; url: string; stats?: string; official?: boolean }
export type HubSources = { sources: HubSource[]; active: Record<HubKind, string> }
export type HubChange =
  | { action: 'save'; name: string; url: string; kind: RankedKind; id?: string; stats?: string }
  | { action: 'save'; id: string; stats?: string }
  | { action: 'activate'; kind: RankedKind; id: string }
  | { action: 'remove'; id: string }
  | { action: 'reset'; kind: RankedKind }
export type HubRating = {
  downloads: number
  likes: number
  ratingSum: number
  ratingCount: number
  liked: boolean
  myRating: number
}
export type HubStats = {
  mode: 'local' | 'community'
  rows: Record<string, HubRating>
  warning?: string
  entries?: (HubEntry | string)[]
  next?: string
}
export type HubOrder = 'downloads' | 'likes' | 'rating'
export type HubStatsRequest = { kind: RankedKind; source?: string } & (
  | { action: 'list'; keys?: string[] }
  | { action: 'rank'; order: HubOrder; catalog: string; after?: string; include?: string }
  | { id: string; version: number; action: 'download' | 'like' | 'rate'; value: boolean | number }
)
function client() {
  return typeof window === 'undefined'
    ? undefined
    : (window as Window & { imageStride?: DesktopBridge }).imageStride
}
export async function hubSources(change?: HubChange): Promise<HubSources> {
  const bridge = client()
  if (bridge?.hubSources) return bridge.hubSources(change)
  if (change) throw Error('请在 ImageStride 桌面版中管理共享库。')
  return {
    sources: [
      {
        id: 'official',
        name: 'GitHub',
        official: true,
        url: endpoints.github,
      },
      {
        id: 'cloudflare',
        name: 'Cloudflare',
        official: true,
        url: endpoints.cloudflare,
        stats: endpoints.cloudflare,
      },
    ],
    active: { preset: 'cloudflare', workflow: 'cloudflare', model: 'official' },
  }
}
export async function hubStats(request: HubStatsRequest): Promise<HubStats> {
  if (request.source === 'official') return { mode: 'local', rows: {} }
  const bridge = client()
  if (bridge?.hubStats) return bridge.hubStats(request)
  if (request.action === 'list') return { mode: 'local', rows: {} }
  throw Error('请在 ImageStride 桌面版中使用排行榜。')
}
