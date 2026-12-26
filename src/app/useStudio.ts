import { useState, useRef, useCallback, useEffect } from 'react'
import { keepFile, saveLibrary, removePhotos, loadFile } from '../platform/storage'
import { desktop, type Source } from '../platform/desktop'
import { importPhoto } from '../engine/render'
import { markExported } from '../features/export/exportTask'
import {
  activeProject,
  prepareChange,
  prepareCopies,
  rememberExports,
  replay,
  type PhotoChange as Change,
} from '../core/photoHistory'
import type { Edit, Library, Photo, Project } from '../core/model'
import type { CameraInfo } from '../engine/develop/settings'
import { backfillCamera } from './rawMetadata'
import { checkCopyName, copyNameContext } from '../core/copyNames'

type Undo = { actions: Change[]; position: number }
const empty: Undo = { actions: [], position: 0 }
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
  const [targets, setTargets] = useState<string[]>([])
  const [importing, setImporting] = useState('')
  const [notice, setNotice] = useState('')
  const timer = useRef(0)
  const [saved, setSaved] = useState<'saving' | 'saved' | 'memory'>(persistent ? 'saved' : 'memory')
  const memory = useRef(!persistent)
  const say = useCallback((text: string) => {
    setNotice(text)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setNotice(''), 2500)
  }, [])
  useEffect(() => {
    if (memory.current) {
      setSaved('memory')
      return
    }
    let active = true
    setSaved('saving')
    saveLibrary(library)
      .then(() => {
        if (active) setSaved('saved')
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
  }, [library, say])
  const project = library.projects.find((p) => p.id === library.active)!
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
  const selected = current ? [current.id, ...targets.filter((id) => id !== current.id)] : []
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
    update({ current: id })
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
  }
  async function add(files: (File | Source)[], newProject = false) {
    if (!files.length || importing) return 0
    const added: Photo[] = []
    for (const [i, file] of files.entries()) {
      setImporting(
        ('raw' in file && file.raw ? '正在解码 RAW  ' : '正在导入 ') +
          (i + 1) +
          ' / ' +
          files.length +
          ' · ' +
          file.name,
      )
      if ('id' in file) {
        try {
          const blob = await loadFile(file.id)
          const photo = await importPhoto(new File([blob], file.name))
          added.push({
            ...photo,
            id: file.id,
            raw: file.raw,
            camera: file.raw ? await desktop?.cameraInfo(file.id) : undefined,
          })
        } catch {
          /* Skip damaged or unsupported originals without blocking the project. */
        }
        continue
      }
      if (
        !/^image\/(jpeg|png|webp|bmp|avif)$/.test(file.type) &&
        !/[.](jpe?g|png|webp|bmp|avif)$/i.test(file.name)
      )
        continue
      try {
        const p = await importPhoto(file)
        if (!(await keepFile(p.id, file))) memory.current = true
        added.push(p)
      } catch {
        /* A bad file must not abort the rest of the batch. */
      }
    }
    if (added.length && newProject) {
      const folder = 'folderName' in files[0] ? files[0].folderName : ''
      const base = (folder || added[0].name.replace(/\.[^.]+$/, '')).trim().slice(0, 48) || '导入照片'
      const names = new Set(latest.current.projects.map((p) => p.name.toLowerCase()))
      let name = base
      for (let n = 2; names.has(name.toLowerCase()); n++) name = base + ' (' + n + ')'
      create(name, added)
    } else if (added.length) {
      // A background export can finish while a large RAW batch is decoding.
      // Append to the live project instead of replacing its newer status.
      setLibrary((prev) => ({
        ...prev,
        projects: prev.projects.map((p) =>
          p.id === project.id ? { ...p, photos: [...p.photos, ...added], current: added[0].id } : p,
        ),
      }))
      if (latest.current.active === project.id) setTargets([])
    }
    const invalid = files.length - added.length
    setImporting('')
    say(
      '已导入 ' +
        added.length +
        ' 张' +
        (invalid ? '，跳过 ' + invalid + ' 个损坏或不支持的文件' : '') +
        (memory.current ? ' · 仅本次浏览可用' : ''),
    )
    return added.length
  }
  function record(action: Change) {
    setHistory((prev) => {
      const actions = [...prev.actions.slice(0, prev.position), action].slice(-60)
      return { actions, position: actions.length }
    })
  }
  function exported(id: string, completed: Photo[]) {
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
    const result = replay(live.photos, history.actions, history.position, position)
    update({ photos: result.photos, ...(result.selection ? { current: result.selection[0] } : {}) })
    if (result.selection) setTargets(result.selection.slice(1))
    setHistory((prev) => ({ ...prev, position }))
  }
  function change(edit: Edit, title: string) {
    commit(title, (p) => (p.id === current.id ? { ...p, edit } : p))
  }
  function mark(id: string, changes: Partial<Pick<Photo, 'flag' | 'rejected' | 'stars' | 'label'>>) {
    const ids = new Set(selected.includes(id) ? selected : [id])
    commit(
      changes.stars !== undefined ? '星级评分' : changes.label !== undefined ? '设置色标' : '标记照片',
      (p) =>
        ids.has(p.id)
          ? {
              ...p,
              ...changes,
              ...(changes.flag ? { rejected: false } : changes.rejected ? { flag: false } : {}),
            }
          : p,
    )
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
    setImporting('正在移出项目')
    try {
      await removePhotos(withoutPhotos(latest.current), ids, memory.current)
      if (latest.current.active === project.id) {
        setTargets([])
        setHistory(empty)
      }
      setLibrary(withoutPhotos)
      say('已移出 ' + ids.length + ' 张照片，磁盘原片未改动')
    } catch {
      say('未能移出照片，请稍后重试')
    } finally {
      setImporting('')
    }
  }
  return {
    library,
    setLibrary,
    notice,
    say,
    importing,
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
