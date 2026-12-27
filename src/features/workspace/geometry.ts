import {
  clamp,
  isSide,
  type Layout,
  type Size,
  type Box,
  type Part,
  type FilmEdge,
  type Point,
  type PanelEdge,
  type ShelfEdge,
} from './layout.ts'

type Area = Part | 'photo'
export type Position = PanelEdge | FilmEdge | ShelfEdge
type Track = { area: Part; px: number }
const track = (area: Part, px: number) => ({ area, px })
export const limits = {
  filmHeight: [110, 250],
  filmWidth: [136, 280],
  presetWidth: [272, 460],
  panelWidth: [318, 600],
  floatingHeight: [350, 4096],
} as const
const pad = 8
export function floatingBox(layout: Layout, room: Size) {
  const { x, y, width: w, height: h } = layout.floating
  const width = clamp(w, 318, Math.min(600, room.width - 2 * pad))
  const height = layout.collapsed ? 34 : clamp(h, 350, room.height - 2 * pad)
  const left = pad + Math.round(x * Math.max(0, room.width - width - 2 * pad))
  const top = pad + Math.round(y * Math.max(0, room.height - height - 2 * pad))
  return { x: left, y: top, width, height }
}
export function floatAt(room: Size, box: Box) {
  const axis = (p: number, space: number) => clamp((p - pad) / Math.max(1, space - 2 * pad), 0, 1)
  return { x: axis(box.x, room.width - box.width), y: axis(box.y, room.height - box.height) }
}

// One model supplies both the actual grid and the proposed drop area.
// Vertical docks span the workspace; horizontal tracks span the photo column.
// The photo never changes DOM parent when opening/collapsing/reordering docks.
export function arrange(l: Layout, room: Size, looks = false, external = false) {
  const { width: w, height: h } = room
  const rail = w <= 1100 ? 50 : 56
  const filmSide = isSide(l.film)
  const toolSide = isSide(l.tools)
  const floating = !external && l.panel === 'floating'
  const panelEdge: 'left' | 'right' = !external && l.panel === 'left' ? 'left' : 'right'
  const presetSide = isSide(l.presets) ? l.presets : external ? 'left' : panelEdge
  const tools = l.hideTools ? 0 : toolSide ? (l.toolNames ? 72 : 48) : l.toolNames ? 56 : 44
  const panelMin = w <= 1100 ? 318 : 336
  const autoWidth = Math.round(clamp(w * 0.26, panelMin, 424))
  const minPhotoWidth = clamp(w - 560, 282, 488)
  const usable = w - (toolSide ? tools : 0) - minPhotoWidth
  // Keep a preset dock opposite the inspector on its chosen side, even in
  // compact windows. Never persist a temporary fold or a clamped width.
  const opposite = looks && !external && !floating && isSide(l.presets) && presetSide !== panelEdge
  const shelfMin = limits.presetWidth[0]
  const minSidebar = Math.max(
    floating || external ? 0 : l.collapsed ? rail : panelMin,
    opposite ? rail + shelfMin : 0,
  )
  const filmMax = filmSide
    ? Math.min(280, usable - minSidebar)
    : Math.min(250, h - (toolSide ? 0 : tools) - 300)
  const autoFilm = filmSide ? 172 : h < 730 ? 112 : 134
  const filmMin = filmSide ? 136 : 110
  const film = l.filmCollapsed
    ? 34
    : clamp((filmSide ? l.filmWidth : l.filmHeight) || autoFilm, filmMin, filmMax)
  const afterFilm = usable - (filmSide ? film : 0)
  const panelCollapsed = l.collapsed || (opposite && afterFilm < panelMin + shelfMin)
  const panelMax = Math.min(600, Math.max(panelMin, afterFilm - (opposite ? shelfMin : 0)))
  const panel =
    floating || external ? 0 : panelCollapsed ? rail : clamp(l.panelWidth || autoWidth, panelMin, panelMax)
  const free = afterFilm - panel
  // Same-side docks can share the inspector's slot when space is tight.
  const allowShelf = l.presets === 'auto' ? w >= 1600 && !floating && !l.collapsed : true
  const dual = looks && (external || (allowShelf && free >= shelfMin))
  const presetMax = Math.max(shelfMin, Math.min(limits.presetWidth[1], free))
  const presets = dual
    ? clamp(l.presetWidth || Math.round(clamp(w * 0.17, 298, 366)), shelfMin, presetMax)
    : 0

  const left: Track[] = [],
    right: Track[] = [],
    above: Track[] = [],
    below: Track[] = []
  function add(area: Part, where: Position, px: number) {
    if (px <= 0) return
    if (where === 'left') left.push(track(area, px))
    else if (where === 'right') right.unshift(track(area, px))
    else if (where === 'top') above.push(track(area, px))
    else if (where === 'bottom') below.unshift(track(area, px))
  }
  add('tools', l.tools, tools)
  add('panel', l.panel, panel)
  add('presets', presetSide, presets)
  add('film', l.film, film)
  const sum = (a: Track[]) => a.reduce((n, t) => n + t.px, 0)
  const photo: Box = {
    x: sum(left),
    y: sum(above),
    width: w - sum(left) - sum(right),
    height: h - sum(above) - sum(below),
  }
  const row = (middle: Area) =>
    '"' + [...left.map((t) => t.area), middle, ...right.map((t) => t.area)].join(' ') + '"'
  const template = (start: Track[], end: Track[]) =>
    [...start.map((t) => t.px + 'px'), 'minmax(0,1fr)', ...end.map((t) => t.px + 'px')].join(' ')
  const grid = {
    gridTemplateAreas: [
      ...above.map((t) => row(t.area)),
      row('photo'),
      ...below.map((t) => row(t.area)),
    ].join(' '),
    gridTemplateColumns: template(left, right),
    gridTemplateRows: template(above, below),
  }
  const boxes: Partial<Record<Part, Box>> = {}
  function fill(tracks: Track[], offset: number, vertical: boolean) {
    for (const { area, px } of tracks) {
      boxes[area] = vertical
        ? { x: offset, y: 0, width: px, height: h }
        : { x: photo.x, y: offset, width: photo.width, height: px }
      offset += px
    }
  }
  fill(left, 0, true)
  fill(right, photo.x + photo.width, true)
  fill(above, 0, false)
  fill(below, photo.y + photo.height, false)
  const float = floatingBox(l, room)
  if (floating) boxes.panel = float
  return {
    grid,
    photo,
    boxes,
    rail,
    panelEdge,
    presetSide,
    dual,
    panel,
    panelCollapsed,
    panelMin,
    panelMax,
    film,
    filmMin,
    filmMax,
    presets,
    presetMax,
    float,
  }
}

export type Geometry = ReturnType<typeof arrange>
export function dockAt(part: Part, point: Point, area: Size, floating = false): Position | undefined {
  const { x, y } = point
  const { width: w, height: h } = area
  if (x < 0 || x > w || y < 0 || y > h) return
  const edges: [Position, number][] = [
    ['left', x / Math.min(200, w * 0.22)],
    ['right', (w - x) / Math.min(200, w * 0.22)],
  ]
  if (part === 'tools' || part === 'film') edges.push(['top', y / Math.min(125, h * 0.22)])
  if (part === 'film') edges.push(['bottom', (h - y) / Math.min(125, h * 0.22)])
  const [nearest, distance] = edges.sort((a, b) => a[1] - b[1])[0]
  if (distance <= (floating && part === 'panel' ? 0.28 : 1)) return nearest
  return part === 'panel' ? 'floating' : undefined
}
