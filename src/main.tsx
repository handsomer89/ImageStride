import { useEffect, useState, useRef, useMemo, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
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
  X,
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
} from './model'
import { sourceFor, renderPixels, read, samples, resize, pixelsCanvas, outputFor } from './render'
import { loadLibrary } from './storage'
import Viewer from './Viewer'
import Filmstrip from './Filmstrip'
import ExportDialog from './ExportDialog'
import SyncDialog from './SyncDialog'
import { Adjust, Looks, MixPanel, type Panel } from './Adjust'
import thirdParty from '../THIRD_PARTY_NOTICES.md?raw'
import license from '../LICENSE?raw'
import faceLicense from '../third_party/pico/LICENSE?raw'

type Mode = 'single' | 'compare' | 'reference'
type Tool = 'hand' | 'crop' | 'heal' | 'liquify'
type Dialog = 'sync' | 'save' | 'projects' | 'reference' | 'export' | 'help' | 'remove' | null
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
  ['质感', Aperture],
  ['预设', Layers],
  ['历史', History],
] as const

function Popup({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    dialog.current!.showModal()
  }, [])
  return (
    <dialog
      className="popup"
      ref={dialog}
      onCancel={close}
      aria-label={title}
      onClick={(e) => {
        if (e.target === dialog.current) close()
      }}
    >
      <div>
        <div className="modal-head">
          <b>{title}</b>
          <button onClick={close} aria-label="关闭">
            <X size={17} />
          </button>
        </div>
        <div className="modal-content">{children}</div>
      </div>
    </dialog>
  )
}

function Help() {
  return (
    <>
      <div className="keys">
        {[
          ['导入照片', 'Ctrl + O'],
          ['导出所选', 'Ctrl + E'],
          ['连续选择 / 多选', 'Shift / Ctrl + 单击'],
          ['同步到选中图片', 'Ctrl + C'],
          ['选择所有照片', 'Ctrl + A'],
          ['上一张 / 下一张', '← / →'],
          ['按住看原图', '~ 或空格'],
          ['显示或隐藏面板', 'Tab'],
          ['抓手 / 裁剪 / 污点修复', 'H / C / J'],
          ['星级 / 切换旗标', '0 – 5 / P'],
          ['撤销 / 重做', 'Ctrl + Z / Y'],
          ['重置单项', '双击滑杆名称'],
        ].map(([name, hotkey]) => (
          <div key={name}>
            <span>{name}</span>
            <kbd>{hotkey}</kbd>
          </div>
        ))}
      </div>
      <p>ImageStride 0.1 · 本地交互原型</p>
      <p>
        照片副本和调整保存在当前浏览器的本地存储中。更换浏览器、移动页面或清理站点数据可能导致无法访问项目，请保留原片并及时导出。历史记录仅在本次打开项目期间可用。
      </p>
      <p>
        示例照片由 AI 生成。人像工具使用本地正脸检测和肤色估算，可能漏检或误选。创意页仅提供本地调色配方。
      </p>
      {[
        ['ImageStride · MITNC-1.1', license],
        ['本地人脸检测 · pico', faceLicense],
        ['第三方组件许可', thirdParty],
      ].map(([name, text]) => (
        <details key={name}>
          <summary>{name}</summary>
          <pre>{text}</pre>
        </details>
      ))}
    </>
  )
}

function usePhoto(current: Photo | undefined, edit: Edit, draft: boolean) {
  const id = current?.id
  const rotation = current?.edit.rotation,
    mirror = current?.edit.mirror
  const [source, setSource] = useState<{ key: string; c: HTMLCanvasElement } | null>(null)
  const [error, setError] = useState(false)
  const key = id + ':' + rotation + ':' + mirror
  useEffect(() => {
    setError(false)
    let alive = true
    if (current)
      sourceFor(current, 2048)
        .then((c) => {
          if (alive) setSource({ c, key })
        })
        .catch(() => {
          if (alive) setError(true)
        })
    return () => {
      alive = false
    }
  }, [key])
  const original = source?.key === key ? source.c : null
  const pixels = useMemo(() => (original ? read(original) : null), [original])
  const fast = useMemo(() => (original ? read(resize(original, 860)) : null), [original])
  const processed = useMemo(() => {
    const src = draft ? fast : pixels
    if (!src || !original) return null
    const data = renderPixels(src, edit)
    return data === pixels ? original : pixelsCanvas(data)
  }, [edit, pixels, fast, draft, original])
  return { original, processed, error }
}

function Studio({ initial, persistent }: { initial: Library; persistent: boolean }) {
  const s = useStudio(initial, persistent)
  const { project, library, current, photos, selected, saved, history, say } = s
  const [page, setPage] = useState<Page>('精修')
  const [panel, setPanel] = useState<Panel>('调色')
  const [tool, setTool] = useState<Tool>('hand')
  const [mode, setMode] = useState<Mode>('single')
  const [modal, show] = useState<Dialog>(null)
  const [removing, setRemoving] = useState<string[]>([])
  const [draft, setDraft] = useState<Edit | null>(null)
  const [look, setLook] = useState<Preset | null>(null)
  const [peek, setPeek] = useState(false)
  const [zen, setZen] = useState(false)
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
  function withPreset(e: Edit, p: Preset) {
    const next = patchValues(e, p.values, false)
    if (p.mixer) {
      next.mixer = p.mixer
      next.manualMixer = false
    }
    return creative
      ? syncEdit(
          next,
          e,
          keys.filter((k) => p.values[k] !== undefined),
          true,
          !!p.mixer,
        )
      : next
  }
  const preview = useMemo(() => (look ? withPreset(edit, look) : edit), [look, edit, creative])
  const { original, processed, error } = usePhoto(current, preview, !!draft)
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
  }, [current?.id])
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
    if (id !== project.id) {
      setRef('')
      setMode('single')
      s.activate(id)
      switchPage('精修')
      setPanel('调色')
    }
    close()
  }
  function openPhotos() {
    file.current?.click()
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
      if (ctrl && k === 'o') {
        e.preventDefault()
        openPhotos()
        return
      }
      if (!current) return
      if (ctrl) {
        if (k === 'a') s.all(visibleIds.current)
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
        {creative || panel === '预设' ? (
          original && (
            <Looks
              original={original}
              presets={library.presets}
              save={() => show('save')}
              creative={creative}
              preview={setLook}
              count={selected.length}
              apply={(p) => {
                const n = s.commit('应用「' + p.name + '」', (q) =>
                  (creative ? selected.includes(q.id) : q.id === current.id)
                    ? { ...q, edit: withPreset(q.edit, p) }
                    : q,
                )
                say(n ? '已应用到 ' + n + ' 张照片' : '参数未变化')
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
      className={'studio' + (zen ? ' zen' : '') + (creative ? ' creative' : '')}
      onDragOver={(e) => {
        e.preventDefault()
        if (!modal && e.dataTransfer.types.includes('Files')) setDragging(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        if (!modal) s.add(Array.from(e.dataTransfer.files))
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
          <button className="brand" title="本地项目" onClick={openProjects}>
            <svg viewBox="0 0 32 28" width="29" height="26" aria-hidden="true">
              <path fill="currentColor" d="M1 24 13 4h8L9 24zm12 0L25 4h7L20 24z" />
            </svg>
            <strong>ImageStride</strong>
          </button>
          <i />
          <button className="project" onClick={openProjects}>
            <span>{project.name}</span>
            <ChevronDown size={14} />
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
          <button className="primary" onClick={openPhotos}>
            <ImagePlus size={17} />
            导入照片
          </button>
        </div>
      ) : (
        <main className={'work' + (gallery ? ' gallery' : '')}>
          {!gallery && (
            <>
              <div className="tools">
                <button onClick={openPhotos} title="Ctrl + O">
                  <ImagePlus />
                  导入
                </button>
                <i />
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
                  <div className="loading">{error ? '无法读取照片，请重新导入' : <LoaderCircle />}</div>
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
              onImport={openPhotos}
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
            {library.projects.map((p) => (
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
      {modal === 'remove' && (
        <Popup title="移出项目" close={close}>
          <b>
            从「{project.name}」移出 {removing.length} 张照片？
          </b>
          <p>
            将删除所选照片的浏览器副本和编辑记录，清空本次项目的撤销历史。磁盘原片保持不变。此操作无法撤销。
          </p>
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
          current={current}
          photos={photos}
          selected={selected}
          onSave={(preset) => {
            s.setLibrary((prev) => ({ ...prev, presets: [preset, ...prev.presets] }))
            close()
            say('已保存至「预设 · 我的」')
          }}
          onClose={close}
          onSync={(ids, fields, protect, withMixer) => {
            const targets = new Set(ids)
            const n = s.commit('批量同步 ' + ids.length + ' 张', (p) =>
              targets.has(p.id) && p.id !== current.id
                ? { ...p, edit: syncEdit(current.edit, p.edit, fields, protect, withMixer) }
                : p,
            )
            s.focus(current.id, ids)
            close()
            say(n ? '已同步 ' + n + ' 张照片，可一次撤销' : '没有需要更新的参数')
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

async function main() {
  const root = createRoot(document.getElementById('root')!)
  root.render(
    <div className="loading">
      <LoaderCircle />
      ImageStride
    </div>,
  )
  let initial: Library | undefined,
    persistent = true
  try {
    initial = await loadLibrary()
  } catch {
    persistent = false
  }
  if (!initial) {
    const photos = await samples()
    initial = {
      projects: [{ id: 'demo', name: '夏日原野', photos, current: photos[2].id }],
      active: 'demo',
      presets: [],
    }
  }
  root.render(<Studio initial={initial} persistent={persistent} />)
}
main().catch(() => {
  document.getElementById('root')!.textContent = '无法加载本地工作区，请使用新版 Edge 或 Chrome 重新打开。'
})
