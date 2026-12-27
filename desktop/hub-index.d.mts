import type { HubEntry, HubKind } from '../src/core/hub.ts'
export function hubCode(address: Pick<HubEntry, 'kind' | 'id' | 'version' | 'source'>): string
export function parseHubIndex(text: string, kind: HubKind): HubEntry[]
export const pageSize: 24
export function parseHubPart(
  data: unknown,
  kind: HubKind,
  part: 'start',
): {
  total: number
  count: number
  categories: string[]
  first: HubEntry[]
  more: string[]
  search: string
}
export function parseHubPart(data: unknown, kind: HubKind, part: 'page' | 'search'): HubEntry[]
