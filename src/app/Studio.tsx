import { useEffect, useState, useRef, useMemo } from 'react'
import { Help, Popup } from './Help'
import { usePhoto } from './usePhoto'
import {
  ChevronDown,
  PanelsTopLeft,
  Sparkles,
  SquarePen,
  Undo2,
  Redo2,
  Keyboard,
  Download,
  Plus,
  ImagePlus,
  HardDrive,
  FolderOpen,
  Pencil,
  Check,
  Hand,
  Crop as CropIcon,
  Bandage,
  RotateCw,
  FlipHorizontal2,
  RotateCcw,
  Maximize,
  Minimize,
  SlidersHorizontal,
  ScanFace,
  Aperture,
  History,
  Layers,
  Images,
  CopyCheck,
  Info,
  LoaderCircle,
  CircleCheck,
  BookImage,
  Waves,
  Palette,
  ChartSpline,
  Blend,
  Search,
  Cpu,
  Gpu,
  Grid3x3,
  Home,
} from 'lucide-react'
import './studio.css'
import { useStudio } from './useStudio'
import {
  adjust,
  patchValues,
  transform,
  syncEdit,
  sizeOf,
  blank,
  keys,
  sameFace,
  type Edit,
  type Library,
  type Photo,
  type Preset,
} from '../core/model'
import { analyze } from '../engine/portrait/detect'
import { changePortrait } from '../engine/portrait/settings'
import { supportedBody } from '../engine/portrait/shape'
import {
  bodyKeys,
  portraitKeys,
  type Body,
  type Landmarks,
  type PortraitPatch,
} from '../engine/portrait/types'
import { outputFor, sourceFor, setHardware } from '../engine/render'
import { flush, loadFile, keepFile } from '../platform/storage'
import { desktop, type Source } from '../platform/desktop'
import { gpuInfo } from '../engine/gpu'
import { exportStats } from '../engine/workerClient'
import PortraitPanel from '../features/portrait/PortraitPanel'
import CurvePanel from '../features/editor/CurvePanel.tsx'
import LocalPanel from '../features/editor/LocalPanel'
import Creative from '../features/creative/Creative'
import Culling from '../features/library/CullingDialog.tsx'

import { ProjectHome, SearchTools } from '../features/library/ProjectHome'
import './windows.css'
import Viewer from '../features/editor/Viewer'
import Filmstrip from '../features/library/Filmstrip'
import ExportDialog from '../features/export/ExportDialog'
import SyncDialog from '../features/editor/SyncDialog'
import { Adjust, Looks, MixPanel, type Panel } from '../features/editor/Adjust'
type Mode = 'single' | 'compare' | 'reference'
type Tool = 'hand' | 'crop' | 'heal' | 'liquify'
type Dialog =
  | 'sync'
  | 'save'
  | 'projects'
  | 'reference'
  | 'export'
  | 'help'
  | 'remove'
  | 'analyzing'
  | 'device'
  | 'cull'
  | 'search'
  | null
type Page = '精修' | '图库' | '创意'
const tabs = [
  ['图库', PanelsTopLeft],
  ['精修', SquarePen],
  ['创意', Sparkles],
] as const
const panels = [
  ['调色', SlidersHorizontal],
  ['人像', ScanFace],
  ['混色', Palette],
  ['曲线', ChartSpline],
  ['局部', Blend],
  ['质感', Aperture],
  ['预设', Layers],
  ['历史', History],
] as const

export function Studio({ initial, persistent }: { initial: Library; persistent: boolean }) {
  const s = useStudio(initial, persistent)
  const { project, library, current, photos, selected, saved, history, say } = s
  const [page, setPage] = useState<Page>('精修')
  const [panel, setPanel] = useState<Panel>('调色')
  const [tool, setTool] = useState<Tool>('hand')
  const [mode, setMode] = useState<Mode>('single')
  const [modal, show] = useState<Dialog>(null)
  const [removing, setRemoving] = useState<string[]>([])
  const [draft, setDraft] = useState<Edit | null>(null)
  const [progress, setProgress] = useState('')
  const cancelBatch = useRef(false)
  const [look, setLook] = useState<Preset | null>(null)
  const [peek, setPeek] = useState(false)
  const [zen, setZen] = useState(false)
  const [guides, setGuides] = useState(false)
  const [reload, setReload] = useState(0)
  const [overlay, setOverlay] = useState(false)
  const [hardware, switchHardware] = useState(() => localStorage.getItem('compute') !== 'cpu')
  const [activeLayer, selectLayer] = useState('')
  const [recipe, setRecipe] = useState(false)
  const [home, setHome] = useState(false)
  const device = gpuInfo()
  const accelerated = hardware && device.available
  const [projectName, setName] = useState('')
  const [rename, setRename] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [referenceId, setRef] = useState('')
  const [reference, setReference] = useState<HTMLCanvasElement>()
  const file = useRef<HTMLInputElement>(null)
  const visibleIds = useRef<string[]>([])
  const gallery = page === '图库',
    creative = page === '创意'
  const edit = draft ?? current?.edit ?? blank()
  const [lookPoints, setLookPoints] = useState<{ id: string; points: Landmarks }>()
  const orientation = current?.id + ':' + edit.rotation + ':' + edit.mirror + ':' + reload
  function withPortrait(e: Edit, patch?: PortraitPatch, points?: Landmarks, protect = false) {
    if (!patch || !points) return e
    return {
      ...e,
      portrait: changePortrait(e.portrait, points, patch, undefined, protect ? 'protect' : 'sync'),
    }
  }
  function withPreset(e: Edit, p: Preset, points?: Landmarks) {
    const next = patchValues(e, p.values, false)
    if (p.mixer) {
      next.mixer = p.mixer
      next.manualMixer = false
    }
    if (p.curves) {
      next.curves = p.curves
      next.manualCurves = false
    }
    const result = creative
      ? syncEdit(
          next,
          e,
          keys.filter((k) => p.values[k] !== undefined),
          true,
          !!p.mixer,
          !!p.curves,
        )
      : next
    return withPortrait(result, p.portrait, points, creative)
  }
  const preview = useMemo(
    () =>
      look
        ? withPreset(
            edit,
            look,
            edit.portrait?.landmarks ?? (lookPoints?.id === orientation ? lookPoints.points : undefined),
          )
        : edit,
    [look, edit, creative, lookPoints, orientation],
  )
  const { original, processed, error } = usePhoto(
    current,
    preview,
    !!draft,
    accelerated,
    overlay && panel === '局部' && page === '精修',
    reload,
  )
  useEffect(() => {
    if (!desktop || !original || edit.portrait || !look?.portrait) return
    let live = true
    analyze(original, accelerated)
      .then(({ points }) => {
        if (live) setLookPoints({ id: orientation, points })
      })
      .catch(() => {
        if (live) say('预览时人像定位失败')
      })
    return () => {
      live = false
    }
  }, [original, look, accelerated, orientation, edit.portrait, say])
  async function applyBatch(
    items: Photo[],
    patch: PortraitPatch | undefined,
    protect: boolean,
    title: string,
    editFor: (p: Photo, points?: Landmarks, fields?: PortraitPatch) => Edit,
    after?: () => void,
  ) {
    const prepared = new Map<string, Edit>()
    let skipped = 0,
      failed = 0
    cancelBatch.current = false
    if (patch) show('analyzing')
    else close()
    try {
      for (const [i, p] of items.entries()) {
        let points = p.edit.portrait?.landmarks
        let applicable: PortraitPatch | undefined
        if (patch) {
          setProgress('定位人像 ' + (i + 1) + ' / ' + items.length + ' · ' + p.name)
          const fields = portraitKeys.filter(
            (k) => patch[k] !== undefined && (!protect || !p.edit.portrait?.manual.includes(k)),
          )
          if (fields.length) {
            try {
              if (!points) {
                const canvas = p.id === current.id && original ? original : await sourceFor(p, 1280)
                points = (await analyze(canvas, accelerated)).points
              }
              const { width, height } = sizeOf(p, false)
              const available: PortraitPatch = {}
              let missing = false
              for (const k of fields) {
                const usable = bodyKeys.includes(k as keyof Body)
                  ? points.bodies.some((b) => supportedBody(b, width, height, k as keyof Body))
                  : points.faces.length > 0
                if (usable || (!patch[k] && p.edit.portrait?.values[k])) available[k] = patch[k]
                else if (patch[k]) missing = true
              }
              if (missing) skipped++
              if (Object.keys(available).length) applicable = available
            } catch {
              failed++
            }
          }
          if (cancelBatch.current) {
            say('已取消，本次参数未应用')
            return
          }
        }
        prepared.set(p.id, editFor(p, points, applicable))
      }
      const n = s.commit(title, (p) => (prepared.has(p.id) ? { ...p, edit: prepared.get(p.id)! } : p))
      after?.()
      say(
        (n ? '已应用到 ' + n + ' 张照片，可一次撤销' : '没有需要更新的参数') +
          (skipped ? ' · ' + skipped + ' 张缺少人脸或姿态，跳过对应项' : '') +
          (failed ? ' · ' + failed + ' 张识别失败' : ''),
      )
    } finally {
      close()
    }
  }
  const referencePhoto = photos.find((p) => p.id === referenceId)
  useEffect(() => {
    let live = true
    setReference(undefined)
    if (referencePhoto && mode === 'reference')
      outputFor(referencePhoto, 1440, true)
        .then((c) => {
          if (live) setReference(c)
        })
        .catch(() => say('无法读取参考图'))
    return () => {
      live = false
    }
  }, [referencePhoto, mode, say])
  useEffect(() => {
    setDraft(null)
    setTool('hand')
    setOverlay(false)
    selectLayer('')
  }, [current?.id])
  useEffect(() => {
    setOverlay(false)
  }, [panel, page])
  const onIncoming = useRef((files: Source[]) => s.add(files))
  onIncoming.current = async (files) => {
    if (modal || s.importing) {
      say('请先完成当前操作，再导入照片')
      return
    }
    setHome(false)
    await s.add(files)
  }
  useEffect(() => {
    if (!desktop) return
    const unsubscribe = desktop.onOpen((files) => onIncoming.current(files))
    desktop.ready()
    return unsubscribe
  }, [])
  useEffect(() => {
    if (!desktop) return
    return desktop.onClose(async () => {
      if (
        (s.importing || modal === 'export' || modal === 'analyzing' || draft) &&
        !confirm('仍有未完成的操作，关闭后将停止。确认退出？')
      ) {
        desktop!.finishClose(false)
        return
      }
      try {
        await flush()
        desktop!.finishClose(true)
      } catch {
        desktop!.finishClose(confirm('本次项目改动未保存成功。仍要退出吗？'))
      }
    })
  }, [s.importing, modal, draft])
  function close() {
    show(null)
  }
  function view(next: Mode) {
    setMode(next)
    if (next === 'reference' && !referencePhoto) show('reference')
  }
  function pickReference(id: string) {
    setRef(id)
    setMode('reference')
    setPage('精修')
    close()
  }
  function switchPage(next: Page) {
    setPage(next)
    setTool('hand')
    setZen(false)
    if (next === '精修' && creative) setPanel('调色')
  }
  function openProject(id: string) {
    setHome(false)
    if (id !== project.id || home) {
      setRef('')
      setMode('single')
      if (id !== project.id) s.activate(id)
      switchPage('精修')
      setPanel('调色')
    }
    close()
  }
  async function openPhotos(folder = false) {
    if (!desktop) {
      file.current?.click()
      return
    }
    try {
      const files = await desktop.pickSources(folder === true)
      if (files.length) await s.add(files)
    } catch {
      say('无法读取所选文件或文件夹')
    }
  }
  async function copyPhoto(id: string) {
    const source = photos.find((p) => p.id === id)!
    const copy: Photo = {
      ...source,
      id: crypto.randomUUID(),
      copyOf: source.copyOf ?? source.id,
      name: source.name.replace(/(\.[^.]+)$/, '_副本$1'),
      exported: false,
    }
    try {
      if (desktop) copy.id = await desktop.copy(id)
      else if (source.sample === undefined) await keepFile(copy.id, new File([await loadFile(id)], copy.name))
      const next = [...photos]
      next.splice(photos.indexOf(source) + 1, 0, copy)
      s.update({ photos: next, current: copy.id })
      s.focus(copy.id)
      say('已创建独立编辑的虚拟副本')
    } catch {
      say('无法创建副本，请检查原片')
    }
  }
  function openProjects() {
    setRename(false)
    setName('')
    show('projects')
  }
  function setEdit(e: Edit, title: string) {
    setDraft(null)
    s.change(e, title)
  }
  function selectTool(next: Tool) {
    setTool(tool === next ? 'hand' : next)
  }
  function revealPanel(next: Panel) {
    if (page !== '精修') switchPage('精修')
    setPanel(next)
  }
  function step(delta: number) {
    const visible = visibleIds.current
    if (!visible.length) return
    const index = visible.indexOf(current.id)
    s.focus(visible[index === -1 ? 0 : (index + delta + visible.length) % visible.length])
  }
  useEffect(() => {
    function down(e: KeyboardEvent) {
      if (
        modal ||
        s.importing ||
        (e.target instanceof HTMLInputElement && e.target.type !== 'range') ||
        e.target instanceof HTMLSelectElement ||
        e.altKey
      )
        return
      if (e.target instanceof HTMLInputElement && e.key.startsWith('Arrow')) return
      const k = e.key.toLowerCase(),
        ctrl = e.ctrlKey || e.metaKey
      if (home) {
        if (k === 'escape') setHome(false)
        return
      }
      if (ctrl && k === 'f') {
        e.preventDefault()
        show('search')
        return
      }
      if (ctrl && k === 'o') {
        e.preventDefault()
        openPhotos(e.shiftKey)
        return
      }
      if (!current) return
      if (ctrl) {
        if (k === 'a') s.all(visibleIds.current)
        else if (k === "'") copyPhoto(current.id)
        else if (k === 'z' || k === 'y') s.jump(history.position + (k === 'y' || e.shiftKey ? 1 : -1))
        else if (k === 'c') show('sync')
        else if (k === 'e') show('export')
        else return
      } else if (k === 'arrowleft' || k === 'arrowright') step(k === 'arrowleft' ? -1 : 1)
      else if (k === 'escape') {
        setTool('hand')
        setZen(false)
        s.focus(current.id)
      } else if (k === 'tab' && !gallery) setZen((v) => !v)
      else if (e.code === 'Backquote' || k === ' ') setPeek(true)
      else if (k === 'p') s.mark(current.id, { flag: !current.flag })
      else if (/^[0-5]$/.test(k)) s.mark(current.id, { stars: Number(k) })
      else if (/^[6-9]$/.test(k)) s.mark(current.id, { label: ['红', '黄', '绿', '蓝'][Number(k) - 6] })
      else if (!gallery && ['c', 'j', 'h'].includes(k))
        setTool(k === 'c' ? 'crop' : k === 'j' ? 'heal' : 'hand')
      else return
      e.preventDefault()
    }
    function up(e: KeyboardEvent) {
      if (e.code === 'Backquote' || e.key === ' ') setPeek(false)
    }
    function blur() {
      setPeek(false)
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
    }
  })
  const batch = photos.filter((p) => selected.includes(p.id))
  const exportItems = useMemo(
    () => batch.map((p) => ({ id: p.id, name: p.name, thumb: p.thumb, edit: p.edit, ...sizeOf(p) })),
    [photos, selected.join()],
  )
  const canEdit = !!current && !!original && !!processed
  const undo = history.position > 0,
    redo = history.position < history.actions.length
  const pageTitle = saved === 'saved' ? '已保存到本机' : saved === 'saving' ? '正在保存' : '仅当前页面'
  const rail = (
    <>
      <div className="inspector" key={creative ? 'recipe' : panel}>
        {creative && (
          <div className="creative-switch">
            <button className={!recipe ? 'active' : ''} onClick={() => setRecipe(false)}>
              图层
            </button>
            <button className={recipe ? 'active' : ''} onClick={() => setRecipe(true)}>
              批量设计
            </button>
          </div>
        )}
        {creative && !recipe ? (
          <Creative
            key={current?.id}
            layers={edit.layers ?? []}
            activeId={activeLayer}
            onSelect={selectLayer}
            onPreview={(layers) => setDraft({ ...current.edit, layers })}
            onChange={(layers, title) => setEdit({ ...current.edit, layers }, title)}
          />
        ) : creative || panel === '预设' ? (
          original && (
            <Looks
              original={original}
              presets={library.presets}
              save={() => show('save')}
              creative={creative}
              preview={setLook}
              count={selected.length}
              apply={(p) => {
                setLook(null)
                void applyBatch(
                  creative ? batch : [current],
                  p.portrait,
                  creative,
                  '应用「' + p.name + '」',
                  (q, points, portrait) => withPreset(q.edit, { ...p, portrait }, points),
                )
              }}
            />
          )
        ) : panel === '历史' ? (
          <>
            <div className="panel-title">历史记录</div>
            <div className="log">
              {['打开项目', ...history.actions.map((a) => a.title)]
                .map((title, i) => (
                  <button
                    key={i}
                    onClick={() => s.jump(i)}
                    className={history.position === i ? 'active' : i > history.position ? 'future' : ''}
                  >
                    <span>{String(i).padStart(2, '0')}</span>
                    {title}
                    {history.position === i && <Check size={15} />}
                  </button>
                ))
                .reverse()}
            </div>
            <p className="muted-note">点击任意步骤，回到当时的项目编辑状态。最多保留最近 60 步。</p>
          </>
        ) : desktop && panel === '人像' && canEdit ? (
          <PortraitPanel
            key={current.id + ':' + edit.rotation + ':' + edit.mirror + ':' + reload}
            gpu={accelerated}
            original={original}
            edit={edit}
            base={current.edit}
            onChange={(e, title) => (title ? setEdit(e, title) : setDraft(e))}
            onRepair={() => setTool('heal')}
          />
        ) : panel === '曲线' ? (
          <CurvePanel
            curves={edit.curves}
            onChange={(curves, commit) => {
              const e = { ...current.edit, curves, manualCurves: !!curves }
              if (commit) setEdit(e, '曲线')
              else setDraft(e)
            }}
          />
        ) : panel === '局部' ? (
          <LocalPanel
            value={edit.local}
            overlay={overlay}
            onOverlay={setOverlay}
            onChange={(local, commit) => {
              const e = { ...current.edit, local }
              if (commit) setEdit(e, '局部调色')
              else setDraft(e)
            }}
          />
        ) : canEdit && panel === '混色' ? (
          <MixPanel
            edit={edit}
            processed={processed}
            onChange={(e, done) => (done ? setEdit(e, 'HSL 混色') : setDraft(e))}
          />
        ) : (
          canEdit && (
            <Adjust
              original={original}
              processed={processed}
              edit={edit}
              panel={panel}
              drag={(v) => setDraft(adjust(current.edit, v))}
              apply={(v, title, reset) => {
                const e = current.edit
                if (!reset) setEdit(adjust(e, v), title)
                else if (e.face && panel === '人像')
                  setEdit({ ...e, individuals: e.individuals.filter((f) => !sameFace(e.face!, f)) }, title)
                else setEdit(patchValues(e, v, false), title)
              }}
              selectFace={(face) => setEdit({ ...current.edit, face }, '选择人物')}
            />
          )
        )}
      </div>
      {creative && !recipe ? (
        <div className="sync-bar">
          <button onClick={() => show('sync')}>同步图层</button>
          <button onClick={() => switchPage('精修')}>返回精修</button>
        </div>
      ) : (
        <div className="sync-bar">
          <button onClick={() => show('save')}>
            <BookImage size={15} />
            保存预设
          </button>
          <button onClick={() => show('sync')} title="Ctrl + C">
            <CopyCheck size={15} />
            同步到选中图片
          </button>
        </div>
      )}
      {!creative && (
        <nav className="panel-rail">
          {panels.map(([name, Icon]) => (
            <button key={name} className={panel === name ? 'active' : ''} onClick={() => revealPanel(name)}>
              <Icon size={21} />
              {name}
            </button>
          ))}
          <button title="帮助与软件信息" className="about" onClick={() => show('help')}>
            <Info size={17} />
            帮助
          </button>
        </nav>
      )}
    </>
  )
  return (
    <div
      className={'studio' + (desktop ? ' windows' : '') + (zen ? ' zen' : '') + (creative ? ' creative' : '')}
      onDragOver={(e) => {
        e.preventDefault()
        if (!modal && !home && e.dataTransfer.types.includes('Files')) setDragging(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        if (!modal && !home) {
          const files = Array.from(e.dataTransfer.files)
          if (desktop)
            desktop
              .dropped(files)
              .then(s.add)
              .catch(() => say('无法导入拖放的文件'))
          else s.add(files)
        }
      }}
    >
      <input
        ref={file}
        hidden
        multiple
        type="file"
        accept="image/jpeg,image/png,image/webp,image/bmp,image/avif"
        onChange={(e) => {
          s.add(Array.from(e.target.files ?? []))
          e.target.value = ''
        }}
      />
      <header className="topbar">
        <div className="head-left">
          <button
            className="brand"
            title="本地项目"
            onClick={() => (desktop ? setHome(true) : openProjects())}
          >
            <svg viewBox="0 0 32 28" width="29" height="26" aria-hidden="true">
              <path fill="currentColor" d="M1 24 13 4h8L9 24zm12 0L25 4h7L20 24z" />
            </svg>
            <strong>ImageStride</strong>
          </button>
          <i />
          {desktop && (
            <button className="home-button" title="返回主页" onClick={() => setHome(true)}>
              <Home size={17} />
            </button>
          )}
          <button className="project" onClick={openProjects}>
            <span>{project.name}</span>
            <ChevronDown size={14} />
          </button>
          <button
            className="search-button"
            aria-label="搜索照片和功能"
            title="搜索照片和功能 Ctrl + F"
            onClick={() => show('search')}
          >
            <Search size={16} />
          </button>
        </div>
        <nav className="top-tabs">
          {tabs.map(([name, Icon]) => (
            <button key={name} onClick={() => switchPage(name)} className={page === name ? 'active' : ''}>
              <Icon size={16} />
              {name}
            </button>
          ))}
        </nav>
        <div className="head-right">
          {desktop && (
            <button
              className="device-chip"
              aria-label="硬件加速"
              onClick={() => show('device')}
              title={device.renderer || device.reason}
            >
              {accelerated ? <Gpu size={15} /> : <Cpu size={15} />}
              {accelerated ? 'GPU' : 'CPU'}
            </button>
          )}
          <span className="local" title="照片与处理数据均留在当前设备">
            {saved === 'saved' ? <CircleCheck size={14} /> : <HardDrive size={14} />}
            {pageTitle}
          </span>
          <button title="快捷键与帮助" onClick={() => show('help')} aria-label="快捷键">
            <Keyboard size={19} />
          </button>
          <i />
          <button
            onClick={() => s.jump(history.position - 1)}
            title="撤销 Ctrl + Z"
            aria-label="撤销"
            disabled={!undo}
          >
            <Undo2 size={18} />
          </button>
          <button
            onClick={() => s.jump(history.position + 1)}
            title="重做 Ctrl + Y"
            aria-label="重做"
            disabled={!redo}
          >
            <Redo2 size={18} />
          </button>
          <button className="primary export-action" onClick={() => show('export')} disabled={!current}>
            <Download size={16} />
            导出{selected.length > 1 ? ' (' + selected.length + ')' : ''}
          </button>
        </div>
      </header>
      {!current ? (
        <div className="empty">
          <Images size={50} />
          <h2>{project.name}</h2>
          <span>将本地照片拖到此处，或选择文件开始精修</span>
          <button className="primary" onClick={() => openPhotos()}>
            <ImagePlus size={17} />
            导入照片
          </button>
          {desktop && (
            <button onClick={() => openPhotos(true)}>
              <FolderOpen size={16} />
              导入文件夹
            </button>
          )}
        </div>
      ) : (
        <main className={'work' + (gallery ? ' gallery' : '')}>
          {!gallery && (
            <>
              <div className="tools">
                <button onClick={() => openPhotos()} title="Ctrl + O">
                  <ImagePlus />
                  导入
                </button>
                <i />
                <button onClick={() => setGuides((v) => !v)} className={guides ? 'active' : ''}>
                  <Grid3x3 />
                  参考线
                </button>
                <button className={tool === 'hand' ? 'active' : ''} title="H" onClick={() => setTool('hand')}>
                  <Hand />
                  抓手
                </button>
                <button
                  className={tool === 'crop' ? 'active' : ''}
                  title="C"
                  onClick={() => selectTool('crop')}
                >
                  <CropIcon />
                  裁剪
                </button>
                <button className={tool === 'liquify' ? 'active' : ''} onClick={() => selectTool('liquify')}>
                  <Waves />
                  液化
                </button>
                <button
                  className={tool === 'heal' ? 'active' : ''}
                  title="J"
                  onClick={() => selectTool('heal')}
                >
                  <Bandage />
                  污点修复
                </button>
                <button
                  onClick={() => {
                    setTool('hand')
                    setEdit(transform(current, true), '顺时针旋转')
                  }}
                >
                  <RotateCw />
                  旋转
                </button>
                <button
                  onClick={() => {
                    setTool('hand')
                    setEdit(transform(current, false), '水平翻转')
                  }}
                >
                  <FlipHorizontal2 />
                  水平翻转
                </button>
                <div className="space" />
                <button
                  onClick={() => {
                    setTool('hand')
                    setEdit(blank(), '重置效果')
                  }}
                >
                  <RotateCcw />
                  重置效果
                </button>
                <button onClick={() => revealPanel('预设')}>
                  <Layers />
                  预设
                </button>
                <i />
                <button onClick={() => setZen(true)} title="Tab">
                  <Maximize />
                  专注
                </button>
              </div>
              <div className="stage">
                {canEdit ? (
                  <Viewer
                    key={current.id}
                    original={original}
                    edited={processed}
                    guides={guides}
                    layers={edit.layers}
                    onLayerDrag={
                      creative && !recipe
                        ? (layer, done) => {
                            selectLayer(layer.id)
                            const e = {
                              ...current.edit,
                              layers: current.edit.layers?.map((l) => (l.id === layer.id ? layer : l)),
                            }
                            if (done) setEdit(e, '移动图层')
                            else setDraft(e)
                          }
                        : undefined
                    }
                    reference={reference}
                    {...sizeOf(current, false)}
                    filename={current.name}
                    crop={edit.crop}
                    revision={0}
                    mode={mode}
                    tool={tool}
                    showOriginal={peek}
                    onCrop={(crop) => {
                      setEdit({ ...edit, crop }, '裁剪')
                      setTool('hand')
                    }}
                    onCancel={() => setTool('hand')}
                    onWarp={(path, done) => {
                      const e = { ...current.edit, warps: [...current.edit.warps, ...path] }
                      if (done) setEdit(e, '手动液化')
                      else setDraft(e)
                    }}
                    onHeal={(x, y, r) =>
                      setEdit({ ...edit, spots: [...edit.spots, { x, y, r }] }, '污点修复')
                    }
                    onPickReference={() => show('reference')}
                  />
                ) : (
                  <div className="loading">
                    {error ? (
                      <>
                        无法读取原片
                        {desktop && (
                          <button
                            className="primary"
                            onClick={async () => {
                              try {
                                if (await desktop!.locate(current.id)) setReload((v) => v + 1)
                              } catch {
                                say('请重新选择同名的原片')
                              }
                            }}
                          >
                            重新定位
                          </button>
                        )}
                      </>
                    ) : (
                      <LoaderCircle />
                    )}
                  </div>
                )}
                {look && <div className="look-peek">预览 · {look.name}</div>}
                {zen && (
                  <button className="exit-zen" title="退出专注 Tab" onClick={() => setZen(false)}>
                    <Minimize size={17} />
                    退出专注
                  </button>
                )}
              </div>
              <aside>{rail}</aside>
            </>
          )}
          <div className="film">
            <Filmstrip
              key={project.id}
              visibleIds={visibleIds}
              photos={photos}
              current={current}
              selected={selected}
              onSelect={s.select}
              onOpen={(id) => {
                s.focus(id)
                switchPage('精修')
              }}
              onImport={() => openPhotos()}
              onCopy={copyPhoto}
              onCull={() => show('cull')}
              onFolder={() => openPhotos(true)}
              onRemove={(ids) => {
                setRemoving(ids)
                show('remove')
              }}
              onMark={s.mark}
              mode={mode}
              onMode={view}
              gallery={gallery}
              onAll={s.all}
              onRef={pickReference}
            />
          </div>
        </main>
      )}
      {dragging && (
        <div className="blocker">
          <ImagePlus />
          松开以添加到「{project.name}」
        </div>
      )}
      {home && (
        <ProjectHome
          library={library}
          open={openProject}
          create={(name) => {
            s.create(name)
            setHome(false)
            switchPage('精修')
            setMode('single')
            setPanel('调色')
          }}
          rename={(id, name) =>
            s.setLibrary((prev) => ({
              ...prev,
              projects: prev.projects.map((p) => (p.id === id ? { ...p, name } : p)),
            }))
          }
          trash={(id, trashed) =>
            s.setLibrary((prev) => ({
              ...prev,
              projects: prev.projects.map((p) => (p.id === id ? { ...p, trashed } : p)),
            }))
          }
          onHelp={() => show('help')}
        />
      )}
      {modal === 'analyzing' && (
        <div className="blocker">
          <LoaderCircle />
          {progress}
          <button
            className="primary"
            onClick={() => {
              cancelBatch.current = true
            }}
          >
            取消
          </button>
        </div>
      )}
      {s.importing && (
        <div className="blocker">
          <LoaderCircle />
          {s.importing}
        </div>
      )}
      {s.notice && !modal && (
        <div role="status" className="notice">
          {s.notice}
        </div>
      )}
      {modal === 'projects' && (
        <Popup title="本地项目" close={close}>
          <div className="projects">
            {library.projects
              .filter((p) => !p.trashed)
              .map((p) => (
                <button key={p.id} onClick={() => openProject(p.id)}>
                  {p.photos[0] ? (
                    <img src={p.photos.find((x) => x.id === p.current)?.thumb ?? p.photos[0].thumb} />
                  ) : (
                    <FolderOpen />
                  )}
                  <span>{p.name}</span>
                  <small>{p.photos.length} 张</small>
                  {project.id === p.id && <Check size={15} />}
                </button>
              ))}
          </div>
          <form
            className="name-form"
            onSubmit={(e) => {
              e.preventDefault()
              if (!projectName.trim()) return
              if (rename) s.update({ name: projectName.trim() })
              else {
                s.create(projectName.trim())
                setRef('')
                setMode('single')
                switchPage('精修')
                setPanel('调色')
              }
              close()
            }}
          >
            <input
              type="text"
              maxLength={36}
              placeholder={rename ? '新的名称' : '新项目名称'}
              value={projectName}
              onChange={(e) => setName(e.target.value)}
            />
            <button className="primary" disabled={!projectName.trim()}>
              {!rename && <Plus size={16} />}
              {rename ? '确认重命名' : '新建项目'}
            </button>
          </form>
          <button
            className="rename"
            onClick={() => {
              setName(rename ? '' : project.name)
              setRename(!rename)
            }}
          >
            <Pencil size={13} />
            {rename ? '取消重命名' : '重命名当前项目'}
          </button>
        </Popup>
      )}
      {modal === 'reference' && (
        <Popup title="选择参考图" close={close}>
          <div className="references">
            {photos.map((p) => (
              <button onClick={() => pickReference(p.id)} key={p.id}>
                <img src={p.thumb} alt="" />
                <span>{p.name}</span>
              </button>
            ))}
          </div>
        </Popup>
      )}
      {modal === 'help' && (
        <Popup title="快捷键与帮助" close={close}>
          <Help />
        </Popup>
      )}
      {modal === 'cull' && (
        <Culling
          photos={photos}
          onClose={close}
          onApply={(ids) => {
            const picks = new Set(ids)
            s.commit('智能挑图', (p) => (picks.has(p.id) ? { ...p, stars: 5 } : p))
            s.all(ids)
            close()
            switchPage('图库')
            say('已为 ' + ids.length + ' 张照片标记五星')
          }}
        />
      )}
      {modal === 'search' && (
        <Popup title="搜索照片和功能" close={close}>
          <SearchTools
            photos={photos}
            onFocus={(id) => {
              s.focus(id)
              switchPage('精修')
              close()
            }}
            onPanel={(p) => {
              revealPanel(p)
              close()
            }}
          />
        </Popup>
      )}
      {modal === 'device' && (
        <Popup title="硬件加速" close={close}>
          <div className="device-info">
            <b>{accelerated ? 'GPU 加速已启用' : 'CPU 处理'}</b>
            <p>{device.renderer || '未检测到可用显卡'}</p>
            <p>
              当前会话已完成 {device.frames} 次 GPU 预览渲染，后台导出使用 GPU {exportStats.gpu} /{' '}
              {exportStats.total} 张。无调色的照片无需经过着色器。{device.reason}
            </p>
            <label>
              <input
                type="checkbox"
                checked={hardware}
                onChange={(e) => {
                  const state = e.target.checked
                  setHardware(state)
                  switchHardware(state)
                  localStorage.setItem('compute', state ? 'gpu' : 'cpu')
                }}
              />
              优先使用高性能显卡
            </label>
            <p>
              GPU 用于人脸和姿态识别、曝光、影调、色彩、HSL、锐化和柔肤。不可用时自动改用 CPU。
              瑕疵修复、五官与身形变形、RAW 解码、局部调色和编码由 CPU 完成。
            </p>
            <p>
              {desktop?.compact
                ? '节省内存 · 2048 像素预览 · 48 MiB 预览缓存'
                : '标准模式 · 3072 像素预览 · 112 MiB 预览缓存'}
              。 识别按需启动，结果仅保存在本地，导出逐张处理。
            </p>
          </div>
        </Popup>
      )}
      {modal === 'remove' && (
        <Popup title="移出项目" close={close}>
          <b>
            从「{project.name}」移出 {removing.length} 张照片？
          </b>
          <p>将移除所选照片的项目记录，清空本次项目的撤销历史。磁盘原片保持不变。此操作无法撤销。</p>
          <div className="name-form" style={{ justifyContent: 'flex-end', gap: 24 }}>
            <button onClick={close}>取消</button>
            <button
              className="primary"
              onClick={() => {
                close()
                s.remove(removing)
              }}
            >
              确认移出
            </button>
          </div>
        </Popup>
      )}
      {(modal === 'sync' || modal === 'save') && (
        <SyncDialog
          save={modal === 'save'}
          layersOnly={creative && !recipe && modal === 'sync' && !!current.edit.layers?.length}
          current={current}
          photos={photos}
          selected={selected}
          onSave={(preset) => {
            s.setLibrary((prev) => ({ ...prev, presets: [preset, ...prev.presets] }))
            close()
            say('已保存至「预设 · 我的」')
          }}
          onClose={close}
          onSync={(ids, fields, protect, withMixer, withCurves, withLocal, withLayers, patch) => {
            const targets = new Set(ids)
            void applyBatch(
              photos.filter((p) => targets.has(p.id) && p.id !== current.id),
              patch,
              protect,
              '批量同步 ' + ids.length + ' 张',
              (p, points, portrait) =>
                withPortrait(
                  syncEdit(
                    current.edit,
                    p.edit,
                    fields,
                    protect,
                    withMixer,
                    withCurves,
                    withLocal,
                    withLayers,
                  ),
                  portrait,
                  points,
                  protect,
                ),
              () => s.focus(current.id, ids),
            )
          }}
        />
      )}
      {modal === 'export' && (
        <ExportDialog
          items={exportItems}
          render={(id, edge) => outputFor(photos.find((p) => p.id === id)!, edge)}
          onClose={close}
          onExported={(ids) =>
            s.update({ photos: photos.map((p) => (ids.includes(p.id) ? { ...p, exported: true } : p)) })
          }
        />
      )}
    </div>
  )
}
