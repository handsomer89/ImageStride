import { tr } from '../i18n/index.ts'
import { useState, useRef, useCallback, useEffect, useMemo } from 'react'
import { keepFile, saveLibrary, removePhotos, loadFile, hasTemporaryPhotos } from '../platform/storage'
import { desktop, type Source } from '../platform/desktop'
import { importPhoto } from '../engine/render'
import { importLinear } from '../engine/precision/input'
import { markExported } from '../features/export/exportTask'
import { applyMark, planMark, type Mark } from '../features/library/selection'
import {
  activeProject,
  prepareChange,
  prepareCopies,
  rememberExports,
  replay,
  type PhotoChange as Change,
} from '../core/photoHistory'
import { blank, type Edit, type Library, type Photo, type Project } from '../core/model'
import type { CameraInfo } from '../engine/develop/settings'
import { backfillCamera } from './rawMetadata'
import { checkCopyName, copyNameContext } from '../core/copyNames'

export function discardSources(items: (File | Source | Photo)[]) {
  if (desktop?.discard && items.length) {
    const ids = items.flatMap(item => 'id' in item ? [item.id] : [])
    if (ids.length) void desktop.discard(ids).catch(() => {})
  }
}

type Undo = { actions: Change[]; position: number }
const empty: Undo = { actions: [], position: 0 }
// A home-only session has no active document. This empty selection is never
// placed in the project list or sent to the persistence queue.
const noSelection: Project = { id: '', name: '', photos: [], current: '' }
export function useStudio(initial: Library, persistent: boolean) {
  const [library, displayLibrary] = useState(initial)
  // A background export and an asynchronous edit can finish in the same
  // React batch. Plan both against the latest queued library, not a render
  // snapshot, so the synchronous changed count and undo record stay accurate.
  const latest = useRef(initial)
  const setLibrary = useCallback((apply: (prev: Library) => Library) => {
    latest.current = apply(latest.current)
    displayLibrary(latest.current)
  }, [])
  const [history, setHistory] = useState(empty)
  // Only retire redo registrations after the corresponding database
  // commit. Never revoke an in-flight import or an unsaved copy on error.
  const aliases = useRef(new Set<string>())
  const published = useRef(new Set<string>())
  const historyNow = useRef(history)
  historyNow.current = history
  const [targets, setTargets] = useState<string[]>([])
  const [importing, setImporting] = useState('')
  const [backgroundImport, setBackgroundImport] = useState('')
  const importRun = useRef<{ stop: boolean } | null>(null)
  const [notice, setNotice] = useState('')
  const timer = useRef(0)
  const [saved, setSaved] = useState<'saving' | 'saved' | 'memory'>(persistent ? 'saved' : 'memory')
  const [removing, setRemoving] = useState(false)
  const memory = useRef(!persistent)
  const say = useCallback((text: string) => {
    setNotice(text)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setNotice(''), 2500)
  }, [])
  useEffect(() => {
    // A concurrent export or import may update the library while removal is
    // pending. Save those updates only after applying the removal to them.
    if (removing || library.projectFiles?.standby) return
    // A browser copy can exhaust storage independently of the source import.
    // Never commit a manifest that points to bytes held only in this page.
    if (memory.current || hasTemporaryPhotos(library)) {
      setSaved('memory')
      return
    }
    let active = true
    setSaved('saving')
    saveLibrary(library)
      .then(() => {
        if (!active || library !== latest.current) return
        setSaved('saved')
        if (published.current.size) {
          // A newly added project can be removed before the coalesced
          // snapshot reaches SQLite. Revoke only acknowledged omissions.
          const committed = new Set(library.projects.flatMap(p => p.photos.map(row => row.id)))
          const abandoned = [...published.current].filter(id => !committed.has(id))
          published.current.clear()
          if (abandoned.length) void desktop?.discard?.(abandoned).catch(() => {})
        }
        if (aliases.current.size) {
          const keep = new Set(historyNow.current.actions.flatMap(action =>
            action.copies ? action.after.map(p => p.id) : []))
          const release = [...aliases.current].filter(id => !keep.has(id))
          for (const id of release) aliases.current.delete(id)
          if (release.length) void desktop?.discard?.(release).catch(() => {})
        }
      })
      .catch(() => {
        if (active) {
          setSaved('memory')
          say(desktop ? '无法写入项目数据库，请检查磁盘空间' : '浏览器无法保存项目，本次编辑仅在当前页面可用')
        }
      })
    return () => {
      active = false
    }
  }, [library, removing, say])
  const project = library.projects.find((p) => p.id === library.active) ?? noSelection
  const { photos } = project
  const current = photos.find((p) => p.id === project.current) ?? photos[0]
  const onCameraReady = useCallback(
    (photo: Photo, info: CameraInfo) => {
      const result = backfillCamera(latest.current, project.id, photo, info)
      if (!result) return
      setLibrary(() => result.library)
      setHistory((prev) => ({ ...prev, actions: result.remember(prev.actions) }))
    },
    [project.id, setLibrary],
  )
  const selected = useMemo(
    () => (current ? [current.id, ...targets.filter((id) => id !== current.id)] : []),
    [current?.id, targets],
  )
  function update(partial: Partial<Project>) {
    setLibrary((prev) => ({
      ...prev,
      projects: prev.projects.map((p) => (p.id === project.id ? { ...p, ...partial } : p)),
    }))
  }
  function focus(id: string, others: string[] = []) {
    const live = activeProject(latest.current, project.id)
    if (!live) return
    if (live.photos !== photos) {
      const ids = new Set(live.photos.map((p) => p.id))
      if (!ids.has(id)) return
      others = others.filter((key) => ids.has(key))
    }
    if (live.current !== id) update({ current: id })
    setTargets(others.filter((i) => i !== id))
  }
  function select(id: string, ctrl = false, shift = false) {
    if (shift) {
      const a = photos.indexOf(current),
        b = photos.findIndex((p) => p.id === id)
      setTargets(photos.slice(Math.min(a, b), Math.max(a, b) + 1).map((p) => p.id))
    } else if (ctrl) {
      if (id !== current.id) setTargets((t) => (t.includes(id) ? t.filter((i) => i !== id) : [...t, id]))
    } else focus(id)
  }
  function all(ids: string[]) {
    if (ids.length) focus(ids.includes(current.id) ? current.id : ids[0], ids)
    else setTargets([])
  }
  const exporting = useRef<{ id: string; ids: Set<string>; project?: Project } | undefined>(undefined)
  function trackExport(id?: string, ids?: string[]) {
    exporting.current = id ? { id, ids: new Set(ids) } : undefined
  }
  function replaceLibrary(snapshot: Library) {
    const task = exporting.current
    if (task?.id === latest.current.active) {
      const source = latest.current.projects.find(p => p.id === task.id)!
      task.project = { ...source, photos: source.photos.filter(p => task.ids.has(p.id)) }
    }
    aliases.current.clear()
    published.current.clear()
    setTargets([])
    setHistory(empty)
    setLibrary(() => snapshot)
  }
  function activate(id: string) {
    setLibrary((lib) => ({ ...lib, active: id }))
    setTargets([])
    setHistory(empty)
  }
  function create(name: string, initialPhotos: Photo[] = []) {
    const p = { id: crypto.randomUUID(), name, current: initialPhotos[0]?.id ?? '', photos: initialPhotos }
    setLibrary((prev) => ({ ...prev, projects: [...prev.projects, p], active: p.id }))
    setTargets([])
    setHistory(empty)
    return p.id
  }
  async function readImport(file: File | Source, selected: boolean): Promise<Photo | undefined> {
    if ('id' in file) {
      const { id, name, raw } = file
      const index = await desktop?.photoIndex(id)
      if (index) return {
        id, name, raw, ...index, precisionSource: raw ? 'raw' : 'srgb',
        edit: blank(), exported: false,
      }
      if (selected && raw) {
        const high = await importLinear(id, name).catch(() => undefined)
        if (high) return high
      }
      const photo = await importPhoto(new File([await loadFile(id)], name))
      return {
        ...photo, id, raw, precisionSource: raw ? 'raw' : 'srgb',
        camera: raw ? await desktop?.cameraInfo(id) : undefined,
      }
    }
    if (
      !/^image\/(jpeg|png|webp|bmp|avif)$/.test(file.type) &&
      !/[.](jpe?g|png|webp|bmp|avif)$/i.test(file.name)
    )
      return
    const photo = await importPhoto(file)
    if (!(await keepFile(photo.id, file))) memory.current = true
    return photo
  }
  function stopImport() {
    if (importRun.current) importRun.current.stop = true
    setBackgroundImport('正在完成当前照片…')
  }
  async function add(files: (File | Source)[], newProject = false, onReady?: () => void, createFile?: (photos: Photo[]) => Promise<Library | undefined>) {
    if (!files.length) return 0
    if (importing || importRun.current) {
      discardSources(files)
      say('请等待当前导入完成，或先停止后续导入')
      return 0
    }
    const run = { stop: false }
    importRun.current = run
    const started = performance.now()
    desktop?.diagnosticEvent?.('import.start', { count: files.length })
    const pending: Photo[] = []
    let target = project.id,
      count = 0,
      checked = 0,
      last = 0,
      nextProgress = 0
    async function publish() {
      if (!pending.length) return
      const batch = pending.splice(0)
      const first = count === 0
      if (first && newProject && createFile) {
        setImporting('')
        const snapshot = await createFile(batch)
        if (!snapshot) {
          run.stop = true
          return
        }
        target = snapshot.active
        replaceLibrary(snapshot)
      } else if (first && newProject) {
        const folder = 'folderName' in files[0] ? files[0].folderName : ''
        const base = (folder || batch[0].name.replace(/\.[^.]+$/, '')).trim().slice(0, 48) || '导入照片'
        const names = new Set(latest.current.projects.map((p) => p.name.toLowerCase()))
        let name = base
        for (let n = 2; names.has(name.toLowerCase()); n++) name = base + ' (' + n + ')'
        target = create(name, batch)
      } else {
        // Keep the original destination even if the user navigated away. Never
        // overwrite a later selection, edit, removal, or completed export.
        setLibrary((prev) => ({
          ...prev,
          projects: prev.projects.map((p) =>
            p.id === target
              ? { ...p, photos: [...p.photos, ...batch], current: first || !p.current ? batch[0].id : p.current }
              : p,
          ),
        }))
        if (first && latest.current.active === target) setTargets([])
      }
      if (desktop) for (const photo of batch) published.current.add(photo.id)
      count += batch.length
      last = performance.now()
      if (first) {
        setImporting('')
        onReady?.()
      }
    }
    try {
      for (const file of files) {
        if (run.stop) break
        const progress = ++checked + ' / ' + files.length + ' · ' + file.name
        if (!count) setImporting(tr('raw' in file && file.raw ? '正在读取 RAW' : '正在导入') + ' ' + progress)
        else if (performance.now() >= nextProgress) {
          setBackgroundImport(tr('正在导入') + ' ' + progress)
          nextProgress = performance.now() + 100
        }
        try {
          const photo = await readImport(file, !count && !pending.length)
          if (photo) pending.push(photo)
        } catch {
          /* Skip damaged or unsupported originals without aborting the batch. */
        }
        // Show the first usable photo at once. Bound full-library saves by
        // time even when hundreds of small images finish in a burst.
        if (!count || performance.now() - last >= 1500) await publish()
      }
      await publish()
    } finally {
      if (desktop) {
        const included = new Set(latest.current.projects.flatMap(p => p.photos.map(row => row.id)))
        discardSources(files.filter(file => 'id' in file && !included.has(file.id)))
      }
      if (!count) setImporting('')
      setBackgroundImport('')
      importRun.current = null
      desktop?.diagnosticEvent?.(checked > count ? 'import.failed' : 'import.done', {
        count, failed: checked - count, cancelled: run.stop, ms: performance.now() - started,
      })
    }
    if (run.stop && !count) return 0
    const invalid = checked - count
    say(
      tr(checked < files.length ? '已停止，已导入 {0} 张' : '已导入 {0} 张', count) +
        (invalid ? tr('，跳过 {0} 个损坏或不支持的文件', invalid) : '') +
        (memory.current ? tr(' · 仅本次浏览可用') : ''),
    )
    return count
  }
  function record(action: Change) {
    setHistory((prev) => {
      const actions = [...prev.actions.slice(0, prev.position), action].slice(-60)
      return { actions, position: actions.length }
    })
  }
  async function exported(id: string, completed: Photo[]) {
    const source = exporting.current?.project
    if (source?.id === id && latest.current.active !== id && desktop?.recordExports) {
      // Keep export badges tied to the exact edits that were written.
      const marked = markExported({ projects: [source], active: id, presets: [] }, id, completed).projects[0]
      const ids = marked.photos.filter((p, i) => p !== source.photos[i]).map(p => p.id)
      if (!ids.length) return
      try {
        await desktop.recordExports(id, ids)
        if (exporting.current) exporting.current.project = marked
        setLibrary(prev => ({ ...prev, projects: prev.projects.map(p => p.id === id && p.summary
          ? { ...p, summary: { ...p.summary, exported: p.summary.exported + ids.length } } : p) }))
      } catch { say(tr('项目操作失败，请检查保存状态')) }
      return
    }
    setLibrary((prev) => markExported(prev, id, completed))
    if (latest.current.active === id)
      setHistory((prev) => ({ ...prev, actions: rememberExports(prev.actions, completed) }))
  }
  function commit(title: string, patch: (p: Photo) => Photo) {
    const result = prepareChange(project, latest.current, title, patch)
    if (!result) return 0
    record(result.action)
    update({ photos: result.photos })
    return result.action.after.length
  }
  function addCopies(sources: string[], copies: Photo[]) {
    const next = prepareCopies(project, latest.current, sources, copies)
    if (!next) return false
    if (desktop) for (const photo of copies) aliases.current.add(photo.id)
    record({
      title: copies.length === 1 ? '创建虚拟副本' : '创建 ' + copies.length + ' 张虚拟副本',
      before: [],
      after: copies,
      copies: { sources, selection: selected },
    })
    update({ photos: next, current: copies[0].id })
    setTargets(copies.slice(1).map((c) => c.id))
    return true
  }
  function renameCopy(id: string, input: string) {
    const active = activeProject(latest.current, project.id)
    const photo = active?.photos.find((p) => p.id === id)
    if (!active || !photo?.copyOf) return '未找到该虚拟副本'
    const context = copyNameContext(active.photos, photo)
    const problem = checkCopyName(context, input)
    if (problem) return problem
    const name = input.normalize('NFC') + context.extension
    if (name === photo.name) return ''
    const changed = commit('重命名副本', (p) =>
      p.id === id ? { ...p, name, sourceName: context.source } : p,
    )
    return changed ? '' : '照片已变化，请重新选择副本'
  }
  function jump(position: number) {
    if (position < 0 || position > history.actions.length || position === history.position) return
    const live = activeProject(latest.current, project.id)
    if (!live) return
    const { photos, selection, affected } = replay(live.photos, history.actions, history.position, position, selected)
    update({ photos, ...(selection ? { current: selection[0] } : {}) })
    if (selection && selection !== selected) setTargets(selection.slice(1))
    setHistory((prev) => ({ ...prev, position }))
    const undo = position < history.position
    const verb = tr(undo ? '撤销' : '重做')
    if (affected > 1) say(verb + ' · ' + tr('批量 {0} 张', affected))
    else if (!selection) {
      const action = history.actions[undo ? position : position - 1]
      say([verb, tr(action.title), (undo ? action.before : action.after)[0].name].join(' · '))
    }
    return selection
  }
  function change(edit: Edit, title: string) {
    commit(title, (p) => (p.id === current.id ? { ...p, edit } : p))
  }
  function mark(id: string, changes: Mark) {
    const plan = planMark(photos, new Set(selected), id, changes, true, false, false)
    if (!plan) return
    const ids = new Set(plan.ids)
    commit(plan.title, (p) => (ids.has(p.id) ? applyMark(p, plan.changes) : p))
  }
  async function remove(ids: string[]) {
    const removed = new Set(ids)
    const withoutPhotos = (prev: Library) => ({
      ...prev,
      projects: prev.projects.map((p) => {
        if (p.id !== project.id) return p
        const left = p.photos.filter((photo) => !removed.has(photo.id))
        return { ...p, photos: left, current: removed.has(p.current) ? (left[0]?.id ?? '') : p.current }
      }),
    })
    const before = latest.current
    const next = withoutPhotos(before)
    setRemoving(true)
    setImporting('正在移出项目')
    try {
      await removePhotos(next, ids, memory.current || hasTemporaryPhotos(next))
      if (latest.current.active === project.id) {
        setTargets([])
        setHistory(empty)
      }
      setLibrary((live) => (live === before ? next : withoutPhotos(live)))
      say(tr('已移出 {0} 张照片，磁盘原片未改动', ids.length))
    } catch {
      say('未能移出照片，请稍后重试')
    } finally {
      setRemoving(false)
      setImporting('')
    }
  }
  return {
    library,
    setLibrary,
    replaceLibrary,
    trackExport,
    notice,
    say,
    importing,
    backgroundImport,
    stopImport,
    saved,
    history,
    project,
    photos,
    current,
    onCameraReady,
    selected,
    focus,
    select,
    all,
    activate,
    create,
    add,
    addCopies,
    renameCopy,
    exported,
    commit,
    change,
    mark,
    jump,
    update,
    remove,
  }
}
