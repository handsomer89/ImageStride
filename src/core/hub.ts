import type { ModelId } from '../platform/modelTypes.ts'
import type { DesktopBridge } from '../platform/desktop.ts'
import { validPreview, type PresetPreview } from './presets/preview.ts'
import { parsePresetFile } from './presetFiles.ts'
import { readWorkflow } from '../engine/generation/workflow.ts'
import { normalizeKeywords } from './presets/keywords.ts'
import { hubCode, pageSize, parseHubIndex, parseHubPart } from '../../desktop/hub-index.mjs'
import { hubStats, type HubOrder, type HubStats } from './hubSources.ts'
import { starterImage } from './presets/catalog.ts'

const kinds = { P: 'preset', W: 'workflow', M: 'model' } as const
export { hubCode, parseHubIndex }
export type HubKind = (typeof kinds)[keyof typeof kinds]
type Address = { kind: HubKind; id: string; version: number; source?: string }
export type HubEntry = Address & {
  title: string
  category: string
  description: string
  author: string
  tags: string[]
  sha256?: string
  previewSha256?: string
  beforeSha256?: string
  afterSha256?: string
  modelId?: ModelId
}
export type HubPaging = {
  total: number
  categories: string[]
  pageSize: typeof pageSize
  page: (index: number) => Promise<HubEntry[]>
  search: () => Promise<HubEntry[]>
  detail: (entry: HubEntry) => Promise<HubEntry>
  rank: (order: HubOrder, filter?: HubEntry[], after?: string) => Promise<HubRankPage>
}
type HubRankPage = { entries: HubEntry[]; stats: HubStats; next?: string }
export function loadHubRank(paging: HubPaging, order: HubOrder, filter?: HubEntry[], after?: string) {
  return paging.rank(order, filter, after)
}
export type HubRequest =
  | { kind: HubKind; refresh?: boolean; source?: string; part?: 'start' }
  | { kind: HubKind; source?: string; part: 'page' | 'search' | 'image'; digest: string }
  | (Address & { digest: string; preview: boolean })
export type HubResult = { text: string; cached: boolean; warning?: string; source?: string }
const digestPattern = /^[a-f0-9]{64}$/
export function parseHubCode(text: string): Address | undefined {
  if (typeof text !== 'string' || text.length > 128) return
  const hit = /^IS2\.([PWM])\.([a-z][a-z0-9-]{0,47})\.([1-9]\d{0,5})(?:\.([a-f0-9]{16}))?$/i.exec(text.trim())
  if (!hit || (hit[4] && hit[1].toUpperCase() === 'M')) return
  return {
    kind: kinds[hit[1].toUpperCase() as keyof typeof kinds],
    id: hit[2].toLowerCase(),
    version: Number(hit[3]),
    ...(hit[4] ? { source: hit[4].toLowerCase() } : {}),
  }
}
function bridge() {
  const client =
    typeof window === 'undefined'
      ? undefined
      : (window as Window & { imageStride?: DesktopBridge }).imageStride
  if (!client?.hubRead) throw Error('请在 ImageStride 桌面版中访问共享库。')
  return client
}

// One immutable snapshot per open directory. Search results contain no asset
// addresses. Resolve the exact row again from its verified page before use.
function directory(root: unknown, kind: HubKind, source: string) {
  const { count, total, first, categories, more, search } = parseHubPart(root, kind, 'start')
  const attach = (entry: HubEntry) => ({ ...entry, source })
  const start = first.map(attach)
  const positions = new Map<string, number>()
  const stale = () => Error('资源与目录不一致，请刷新共享库。')
  async function read(part: 'page' | 'search', digest: string) {
    const result = await bridge().hubRead({ kind, source, part, digest })
    if (result.source && result.source !== source) throw stale()
    return parseHubPart(JSON.parse(result.text), kind, part).map(attach)
  }
  async function rows(index: number) {
    if (!Number.isSafeInteger(index) || index < 0 || index > more.length) throw stale()
    if (!index) return start
    const page = await read('page', more[index - 1])
    if (page.length !== Math.min(pageSize, count - index * pageSize)) throw stale()
    return page
  }
  const paging: HubPaging = {
    pageSize,
    total,
    categories,
    async page(index) {
      const items = await rows(index)
      return items.slice(0, Math.max(0, total - index * pageSize))
    },
    async search() {
      const items = count <= pageSize ? start : await read('search', search)
      if (items.length !== count) throw stale()
      items.forEach((entry, index) => positions.set(hubCode(entry), index))
      return items
    },
    async detail(entry) {
      const index = positions.get(hubCode(entry))
      if (index === undefined || entry.source !== source || entry.kind !== kind) throw stale()
      const page = await rows(Math.floor(index / pageSize))
      const exact = page[index % pageSize]
      if (!exact || hubCode(exact) !== hubCode(entry) || exact.title !== entry.title) throw stale()
      return exact
    },
    async rank(order, filter, after) {
      if (source === 'official' || kind === 'model') throw Error('当前来源不支持社区排行。')
      // Positions refer to this catalog revision only. Never send the user's
      // search, clipboard, tags, or a list of local filenames to the service.
      let include: string | undefined
      if (filter) {
        if (!filter.length) return { entries: [], stats: { mode: 'community', rows: {} } }
        const bits = new Uint8Array(Math.ceil(total / 4))
        for (const row of filter) {
          const i = positions.get(hubCode(row))
          if (i === undefined || i >= total || row.source !== source) throw stale()
          bits[i >> 2] |= 1 << i % 4
        }
        if (filter.length < total) include = Array.from(bits, (n) => n.toString(16)).join('')
      }
      const result = await hubStats({
        kind,
        source,
        action: 'rank',
        order,
        catalog: search,
        ...(after && { after }),
        ...(include && { include }),
      })
      if (result.mode !== 'community' || !result.entries || result.entries.length > pageSize)
        throw Error('获取排行榜失败，请刷新后重试。')
      const entries = result.entries.map((row) => {
        if (typeof row !== 'string') return { ...row, kind, source }
        const known = start.find((e, i) => i < total && e.id + '.' + e.version === row)
        if (!known) throw stale()
        return known
      })
      if (filter && include) {
        for (const row of entries) {
          const i = positions.get(hubCode(row))
          if (i === undefined || !(parseInt(include[i >> 2], 16) & (1 << i % 4))) throw stale()
        }
      }
      return { entries, stats: { mode: result.mode, rows: result.rows }, next: result.next }
    },
  }
  return { entries: start.slice(0, total), paging }
}

export async function loadHub(
  refresh = false,
  kind: HubKind = 'preset',
  source?: string,
): Promise<{
  entries: HubEntry[]
  cached: boolean
  warning?: string
  paging?: HubPaging
}> {
  const {
    text,
    cached,
    warning,
    source: resolved,
  } = await bridge().hubRead(
    kind === 'model' ? { kind, refresh, source } : { kind, refresh, source, part: 'start' },
  )
  if (source && resolved && resolved !== source) throw Error('共享库已切换，请重新选择。')
  const origin = resolved ?? source ?? (kind === 'model' ? 'official' : 'cloudflare')
  if (kind !== 'model') {
    const root = JSON.parse(text)
    if (root?.version === 2) return { ...directory(root, kind, origin), cached, warning }
  }
  let entries = parseHubIndex(text, kind).map((row) => ({ ...row, source: origin }))
  if (kind === 'model') {
    const { initModels, models } = await import('../platform/models.ts')
    await initModels()
    const allowed = new Set(models().catalog.map((m) => m.id))
    entries = entries.filter((e) => e.modelId && allowed.has(e.modelId))
  }
  return { entries, cached, warning }
}

async function item(entry: HubEntry, preview = false) {
  const { kind, id, version, source } = entry
  hubCode(entry)
  const digest = preview ? entry.previewSha256 : entry.sha256
  if (!digest || !digestPattern.test(digest)) throw Error('共享资源缺少校验值。')
  const { text } = await bridge().hubRead({
    kind,
    id,
    version,
    preview,
    digest,
    source,
  })
  return text
}

export async function fetchPreview(entry: HubEntry): Promise<PresetPreview | undefined> {
  if (!entry.previewSha256) return
  if (entry.beforeSha256 && entry.afterSha256) {
    const { kind, source } = entry
    const image = async (digest: string) => {
      const bundled = kind === 'preset' && starterImage(digest)
      if (bundled) return bundled
      const { text } = await bridge().hubRead({ kind, source, part: 'image', digest })
      return text
    }
    const [before, after] = await Promise.all([image(entry.beforeSha256), image(entry.afterSha256)])
    const pair = { before, after }
    if (!validPreview(pair)) throw Error('共享预览图格式不正确。')
    return pair
  }
  const preview: unknown = JSON.parse(await item(entry, true))
  if (validPreview(preview)) return preview
}
export async function fetchPreset(entry: HubEntry) {
  if (entry.kind !== 'preset') throw Error('请在预设共享库中选择预设。')
  const { preset } = parsePresetFile('shared.islook', await item(entry))
  if (preset.name !== entry.title) throw Error('预设名称与共享库索引不一致。')
  const keywords = normalizeKeywords([...(preset.keywords ?? []), ...entry.tags])
  return { ...preset, ...(keywords.length ? { keywords } : {}), hubCode: hubCode(entry) }
}
export async function fetchWorkflow(entry: HubEntry) {
  if (entry.kind !== 'workflow') throw Error('请在工作流共享库中选择工作流。')
  const flow = readWorkflow(await item(entry))
  if (flow.name !== entry.title) throw Error('工作流名称与共享库索引不一致。')
  return flow
}
export function openHub() {
  void bridge().hubPage()
}
