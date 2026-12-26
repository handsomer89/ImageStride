import { useState, useRef, useCallback, useEffect } from 'react'
import { keepFile, saveLibrary, removePhotos, loadFile } from '../platform/storage'
import { desktop, type Source } from '../platform/desktop'
import { importPhoto } from '../engine/render'
import { sameEdit } from '../core/equality'
import type { Edit, Library, Photo, Project } from '../core/model'

type Change = { title: string; before: Photo[]; after: Photo[] }
type Undo = { actions: Change[]; position: number }
const empty: Undo = { actions: [], position: 0 }
export function useStudio(initial: Library, persistent: boolean) {
  const [library, setLibrary] = useState(initial)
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
  const selected = current ? [current.id, ...targets.filter((id) => id !== current.id)] : []
  function update(partial: Partial<Project>) {
    setLibrary((prev) => ({
      ...prev,
      projects: prev.projects.map((p) => (p.id === project.id ? { ...p, ...partial } : p)),
    }))
  }
  function focus(id: string, others: string[] = []) {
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
  function create(name: string) {
    const p = { id: crypto.randomUUID(), name, current: '', photos: [] }
    setLibrary((prev) => ({ ...prev, projects: [...prev.projects, p], active: p.id }))
    setTargets([])
    setHistory(empty)
  }
  async function add(files: (File | Source)[]) {
    if (!files.length || importing) return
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
    if (added.length) {
      update({ photos: [...photos, ...added], current: added[0].id })
      setTargets([])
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
  }
  function commit(title: string, patch: (p: Photo) => Photo) {
    const before: Photo[] = [],
      after: Photo[] = []
    const next = photos.map((p) => {
      const q = patch(p)
      if (
        q === p ||
        (sameEdit(p.edit, q.edit) && p.flag === q.flag && p.stars === q.stars && p.label === q.label)
      )
        return p
      before.push(p)
      const changed = p.edit === q.edit ? q : { ...q, exported: false }
      after.push(changed)
      return changed
    })
    if (!after.length) return 0
    const actions = [...history.actions.slice(0, history.position), { title, before, after }].slice(-60)
    setHistory({ actions, position: actions.length })
    update({ photos: next })
    return after.length
  }
  function jump(position: number) {
    if (position < 0 || position > history.actions.length || position === history.position) return
    const map = new Map<string, Photo>()
    for (let n = history.position; n > position; n--)
      for (const p of history.actions[n - 1].before) map.set(p.id, p)
    for (let n = history.position; n < position; n++)
      for (const p of history.actions[n].after) map.set(p.id, p)
    update({ photos: photos.map((p) => map.get(p.id) ?? p) })
    setHistory({ ...history, position })
  }
  function change(edit: Edit, title: string) {
    commit(title, (p) => (p.id === current.id ? { ...p, edit } : p))
  }
  function mark(id: string, changes: Partial<Pick<Photo, 'flag' | 'stars' | 'label'>>) {
    const ids = new Set(selected.includes(id) ? selected : [id])
    commit(
      changes.stars !== undefined ? '星级评分' : changes.label !== undefined ? '设置色标' : '标记照片',
      (p) => (ids.has(p.id) ? { ...p, ...changes } : p),
    )
  }
  async function remove(ids: string[]) {
    const left = photos.filter((p) => !ids.includes(p.id))
    const next = {
      ...project,
      photos: left,
      current: ids.includes(current.id) ? (left[0]?.id ?? '') : current.id,
    }
    const lib = { ...library, projects: library.projects.map((p) => (p.id === project.id ? next : p)) }
    setImporting('正在移出项目')
    try {
      await removePhotos(lib, ids, memory.current)
      setTargets([])
      setHistory(empty)
      setLibrary(lib)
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
    selected,
    focus,
    select,
    all,
    activate,
    create,
    add,
    commit,
    change,
    mark,
    jump,
    update,
    remove,
  }
}
