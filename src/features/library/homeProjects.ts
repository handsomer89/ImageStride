import { modified, type Library, type Project } from '../../core/model.ts'

export type HomeView = 'local' | 'recent' | 'trash'
export type ProjectRow = { project: Project; count: number; edited: number; exported: number }
export const projectStates = {
  all: '全部状态',
  original: '尚未修图',
  edited: '已有修图',
  pending: '含未导出',
  exported: '全部已导出',
  empty: '空项目',
} as const
export const projectOrders = {
  default: '当前优先',
  ascending: '名称升序',
  descending: '名称降序',
  most: '照片从多到少',
  least: '照片从少到多',
} as const
export type HomeState = keyof typeof projectStates
export type HomeOrder = keyof typeof projectOrders
export const visitsKey = 'ImageStride.ProjectVisits.v1'

// Catalog entries have no timestamps. Only include projects actually seen as
// active on this device, newest first, never inferred from their creation order.
export function recentProjects(library: Library, raw: string | null) {
  let stored: unknown = []
  try {
    if (raw && raw.length <= 8192) stored = JSON.parse(raw)
  } catch {
    // A damaged preference must not affect the catalog.
  }
  const valid = new Set(library.projects.map((project) => project.id))
  const ids = [library.active || library.projectFiles?.last, ...(Array.isArray(stored) ? stored : [])]
  return [...new Set(ids.filter((id): id is string => typeof id === 'string' && valid.has(id)))].slice(0, 20)
}

export function projectRow(project: Project): ProjectRow {
  if (project.summary) {
    const { count, edited, exported } = project.summary
    return { project, count, edited, exported }
  }
  let edited = 0
  let exported = 0
  for (const photo of project.photos) {
    if (modified(photo.edit)) edited++
    if (photo.exported) exported++
  }
  return { project, count: project.photos.length, edited, exported }
}

export function hasState({ count: n, edited, exported }: ProjectRow, state: HomeState) {
  switch (state) {
    case 'all':
      return true
    case 'original':
      return n > 0 && edited === 0
    case 'edited':
      return edited > 0
    case 'pending':
      return exported < n
    case 'exported':
      return n > 0 && exported === n
    case 'empty':
      return n === 0
  }
}

export function projectsInView(rows: ProjectRow[], view: HomeView, recent: string[]) {
  if (view === 'recent') {
    const byId = new Map(rows.filter((row) => !row.project.trashed).map((row) => [row.project.id, row]))
    return recent.flatMap((id) => byId.get(id) ?? [])
  }
  const result = rows.filter(({ project }) => !!project.trashed === (view === 'trash')).reverse()
  if (view === 'local') {
    const active = result.findIndex(({ project }) => project.id === recent[0])
    if (active > 0) result.unshift(...result.splice(active, 1))
  }
  return result
}

const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
const normalize = (value: string) => value.normalize('NFKC').toLowerCase()
export function findProjects(
  rows: ProjectRow[],
  query: string,
  state: HomeState,
  order: HomeOrder,
  title: (project: Project) => string = (project) => project.name,
  sortBy = collator,
) {
  const terms = normalize(query.trim()).split(/\s+/)
  const result = rows.filter((row) => {
    if (!hasState(row, state)) return false
    const name = normalize(row.project.name + ' ' + title(row.project))
    return terms.every((term) => name.includes(term))
  })
  if (order === 'default') return result
  return result.sort((a, b) => {
    if (order === 'ascending' || order === 'descending')
      return sortBy.compare(title(a.project), title(b.project)) * (order === 'ascending' ? 1 : -1)
    return (a.count - b.count) * (order === 'most' ? -1 : 1)
  })
}
