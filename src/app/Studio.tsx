import { useEffect, useState, useRef, useMemo, useLayoutEffect, useCallback } from 'react'
import { Help, Popup } from './Help'
import { usePhoto, type Comparison } from './usePhoto'
import DevelopPanel from '../features/develop/DevelopPanel'
import GuardPanel from '../features/guard/GuardPanel'
import LightingPanel from '../features/lighting/LightingPanel'
import LensPanel from '../features/lighting/LensPanel'
import MatchDialog from '../features/matching/MatchDialog'
import FinishPanel from '../features/finishing/FinishPanel'
import HarmonizeDialog from '../features/harmonize/HarmonizeDialog'
import HealingDialog from '../features/healing/HealingDialog'
import type { HealingMode } from '../engine/healing/stroke'
import { uniquePresetName } from '../core/presetFiles'
import { cloneName } from '../core/photoHistory'
import GenerationDialog from '../features/generation/GenerationDialog'
import Settings from '../features/appearance/Settings'
import type { FlowMode, FlowEntry } from '../engine/generation/workflow'
import GarmentPanel from '../features/garment/GarmentPanel'
import { paintGarment } from '../engine/garment/settings'
import { hasDepth, hasMatte, lightEdit } from '../features/editor/scene'
import { hasActiveTone } from '../engine/portrait/toneMode'
import { placeLight } from '../engine/lighting/settings'
import { paintGuard } from '../engine/guard'
import { paintFocus, pickFocus } from '../engine/depth/lens'
import { sampleBalance } from '../engine/develop/meter'
import { preferred, installed } from '../platform/models'
import {
  ChevronDown,
  PanelsTopLeft,
  Settings2,
  Wallpaper,
  Sparkles,
  SquarePen,
  Undo2,
  Redo2,
  Keyboard,
  Plus,
  ImagePlus,
  HardDrive,
  FolderOpen,
  Pencil,
  Check,
  Hand,
  Crop as CropIcon,
  Bandage,
  Stamp,
  Eraser,
  Lasso,
  Workflow,
  Shirt,
  Contrast,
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
  SunMedium,
} from 'lucide-react'
import './studio.css'
import { useStudio } from './useStudio'
import {
  adjust,
  patchValues,
  markManualChanges,
  transform,
  syncEdit,
  sizeOf,
  blank,
  sameFace,
  type Edit,
  type Library,
  type Photo,
  type Preset,
} from '../core/model'
import { withPreset, prepareEffects, needsAnalysis, type Effects } from '../features/editor/recipe'
import { recipeSummary } from '../core/presets/feedback'
import DetailPanel, { detailSource } from '../features/export/DetailPanel'
import { outputFor, setHardware } from '../engine/render'
import { flush, loadFile, keepFile } from '../platform/storage'
import { desktop, type Source, type MemoryProfile } from '../platform/desktop'
import { gpuInfo } from '../engine/gpu'
import { exportStats } from '../engine/workerClient'
import ModelCenter, { ModelButton, useModels, type OpenModels } from '../features/models/ModelCenter'
import { initModels, installModels, inferenceStats } from '../platform/models'
import type { ModelId } from '../platform/modelTypes'
import PortraitWorkspace, { modeNames } from '../features/portrait/PortraitWorkspace'
import { useFaceBoxes } from '../features/portrait/FaceBoxes'
import type { Generate } from '../engine/portrait/learned'
import CurvePanel from '../features/editor/CurvePanel.tsx'
import LutPanel from '../features/editor/LutPanel'
import SemanticPanel from '../features/masks/SemanticPanel'
import BackgroundPanel from '../features/masks/BackgroundPanel'
import { paintRegion, type Overlay } from '../engine/masks/semantic'
import { paintMatte } from '../engine/masks/background'
import type { BrushTarget, MaskPoint } from '../engine/masks/brush'
import LocalPanel from '../features/editor/LocalPanel'
import Creative from '../features/creative/Creative'
import CreativeTools from '../features/creative/CreativeTools'
import { creativeActions } from '../features/creative/shortcuts'
import Culling from '../features/library/CullingDialog.tsx'

import { ProjectHome, SearchTools } from '../features/library/ProjectHome'
import { MissingOriginal } from '../features/library/MissingOriginal'
import './windows.css'
import Viewer, { type ViewCommand } from '../features/editor/Viewer'
import Filmstrip, { Thumbnail } from '../features/library/Filmstrip'
import ExportDialog, { ExportAction, type ExportTask } from '../features/export/ExportDialog'
import SyncDialog from '../features/editor/SyncDialog'
import { Adjust, Looks, MixPanel, type Panel } from '../features/editor/Adjust'
type Mode = 'single' | 'compare' | 'reference'
type Tool = 'hand' | 'crop' | 'heal' | 'liquify'
type Dialog =
  | 'sync'
  | 'paste'
  | 'save'
  | 'projects'
  | 'reference'
  | 'export'
  | 'help'
  | 'remove'
  | 'analyzing'
  | 'models'
  | 'match'
  | 'healing'
  | 'harmonize'
  | 'generation'
  | 'device'
  | 'settings'
  | 'performance'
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
  ['衣物', Shirt],
  ['混色', Palette],
  ['曲线', ChartSpline],
  ['局部', Blend],
  ['背景', Wallpaper],
  ['光影', SunMedium],
  ['质感', Aperture],
  ['后调色', Contrast],
  ['预设', Layers],
  ['历史', History],
] as const

export function Studio({ initial, persistent }: { initial: Library; persistent: boolean }) {
  const s = useStudio(initial, persistent)
  const { project, library, current, photos, selected, saved, history, say } = s
  const [page, setPage] = useState<Page>('精修')
  const [panel, setPanel] = useState<Panel>('调色')
  useModels()
  const [showDetails, setDetails] = useState(false)
  const [lightTab, setLightTab] = useState<'lighting' | 'lens'>('lighting')
  const [matchFace, choosePerson] = useState<number | null>(null)
  const [placing, place] = useState<number | 'white' | 'focus' | null>(null)
  function activatePoint(next: typeof placing) {
    if (next !== null) {
      setTool('hand')
      setOverlay(false)
    }
    place(next)
  }
  const [tool, activateTool] = useState<Tool>('hand')
  const [brush, selectBrush] = useState<BrushTarget | null>(null)
  function setTool(value: Tool) {
    if (brush) setOverlay(false)
    if (placing !== null) setDraft(null)
    place(null)
    selectBrush(null)
    activateTool(value)
  }
  function setBrush(value: BrushTarget | null) {
    activateTool('hand')
    place(null)
    selectBrush(value)
  }
  const [mode, setMode] = useState<Mode>('single')
  const [modal, show] = useState<Dialog>(null)
  const [healing, setHealing] = useState<{ image: HTMLCanvasElement; mode: HealingMode }>()
  const [flowEntry, setFlowEntry] = useState<FlowEntry>({ mode: 'edit' })
  const [suggested, suggest] = useState<ModelId[]>([])
  const [modelFeature, setModelFeature] = useState<string>()
  const openModels: OpenModels = (ids = [], feature) => {
    setModelFeature(feature)
    suggest(ids)
    show('models')
  }
  useEffect(() => {
    if (!desktop) return
    void initModels().then((ids) => {
      if (ids.length) {
        openModels(ids)
        void installModels(ids)
      }
    })
  }, [])
  const [removing, setRemoving] = useState<string[]>([])
  const [exportTask, setExportTask] = useState<ExportTask | null>(null)
  const [draft, setDraft] = useState<Edit | null>(null)
  const [finishPreview, setFinishPreview] = useState<Edit['finish'] | null>(null)
  const [progress, setProgress] = useState('')
  const cancelBatch = useRef(false)
  const busy = useRef(false)
  const blocker = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const node = blocker.current
    if (!node) return
    node.showModal()
    return () => node.close()
  }, [modal, !!s.importing])
  function cancelProcessing() {
    if (cancelBatch.current) return
    cancelBatch.current = true
    setProgress('正在取消…')
    void desktop?.inferenceStop().catch(() => {})
  }
  const [look, previewLook] = useState<Preset | null>(null)
  const [scrubbingLook, setScrubbingLook] = useState(false)
  const setLook = useCallback((next: Preset | null, quick = false) => {
    previewLook(next)
    setScrubbingLook(!!next && quick)
  }, [])
  const [quickLooks, setQuickLooks] = useState(false)
  function closeLooks() {
    setLook(null)
    setQuickLooks(false)
  }
  const [peek, setPeek] = useState(false)
  const [zen, setZen] = useState(false)
  const [guides, setGuides] = useState(false)
  const [cropGuides, setCropGuides] = useState(true)
  const [reload, setReload] = useState(0)
  const [comparison, setComparison] = useState<Comparison>(null)
  function compare(which: Comparison, active: boolean) {
    setMode(active ? 'compare' : 'single')
    setOverlay(false)
    setComparison(active ? which : null)
  }
  function match(who: number | null) {
    choosePerson(who)
    show('match')
  }
  const [overlay, setOverlay] = useState<Overlay>(false)
  const [memory, setMemory] = useState<MemoryProfile>(desktop?.memoryProfile ?? 'auto')
  const [memoryError, setMemoryError] = useState(false)
  const [hardware, switchHardware] = useState(() => localStorage.getItem('compute') !== 'cpu')
  const [activeLayer, selectLayer] = useState('')
  const [chosenTab, selectCreativeTab] = useState<'layers' | 'ai' | 'design'>()
  const creativeTab = chosenTab ?? (desktop && !current?.edit.layers?.length ? 'ai' : 'layers')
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
  const filmKeys = useRef<((e: KeyboardEvent) => boolean) | null>(null)
  const zoomCommand = useRef<((key: ViewCommand) => void) | null>(null)
  // An immutable snapshot within this project, never the OS clipboard.
  const copySource = useRef<Photo | null>(null)
  useEffect(() => {
    copySource.current = null
  }, [project.id])
  useEffect(() => {
    if (copySource.current && !photos.some((p) => p.id === copySource.current?.id)) copySource.current = null
  }, [photos])
  const syncFrom = modal === 'paste' && copySource.current ? copySource.current : current
  const gallery = page === '图库',
    creative = page === '创意'
  const edit = draft ?? current?.edit ?? blank()
  const faceBoxes = useFaceBoxes(
    current?.id,
    page === '精修' &&
      panel === '人像' &&
      tool === 'hand' &&
      !brush &&
      placing === null &&
      !overlay &&
      !zen &&
      !home &&
      !quickLooks &&
      !modal &&
      !s.importing,
  )
  const [lookResult, setLookResult] = useState<{ source: Edit; preset: Preset; edit: Edit }>()
  const preview = useMemo(
    () =>
      finishPreview !== null && panel === '后调色' && page === '精修'
        ? { ...edit, finish: finishPreview }
        : !look
          ? edit
          : lookResult?.source === edit && lookResult.preset === look
            ? lookResult.edit
            : withPreset(edit, look, creative, current),
    [edit, look, creative, current, lookResult, panel, page, finishPreview],
  )
  const comparing: Comparison =
    mode === 'compare' &&
    page === '精修' &&
    comparison &&
    {
      repair:
        panel === '人像' &&
        preview.repair &&
        (preview.repair.mode !== 'classic' ||
          Object.values(preview.repair.people ?? {}).some((p) => p.mode !== 'classic')),
      tone: panel === '人像' && hasActiveTone(preview),
      guard: panel === '人像' && preview.guard?.enabled,
      light:
        panel === '光影' && lightTab === 'lighting' && preview.lighting?.enabled && preview.lighting.useDepth,
      baseline: panel === '调色',
      noise: panel === '调色' && preview.develop?.neural,
    }[comparison]
      ? comparison
      : null
  const labels =
    comparing &&
    {
      repair: [
        '经典祛瑕',
        preview.repair?.mode === 'classic' || !preview.repair ? '单人祛瑕' : modeNames[preview.repair.mode],
      ],
      tone: ['经典匀肤', 'AI 匀肤'],
      guard: ['未保护', '背景保护'],
      light: ['经典打光', 'AI 深度重建'],
      baseline: ['降噪前', '降噪后'],
      noise: [
        '经典降噪',
        preview.develop?.luminance || preview.develop?.colorNoise || preview.develop?.blotches
          ? '混合降噪'
          : 'AI 降噪',
      ],
    }[comparing]
  const { original, before, processed, previewSource, error, alternative, notice, retryNoise, healingInput } =
    usePhoto(
      current,
      preview,
      !!draft || scrubbingLook,
      accelerated,
      page === '精修' ? overlay : false,
      reload,
      comparing,
      s.onCameraReady,
    )
  useEffect(() => {
    if (comparison && !comparing) {
      setComparison(null)
      if (mode === 'compare') setMode('single')
    }
  }, [comparison, comparing, mode])
  useEffect(() => {
    if (!look || scrubbingLook || !desktop || !original || !needsAnalysis(look)) {
      setLookResult(undefined)
      return
    }
    let live = true
    const timer = window.setTimeout(async () => {
      const result = await prepareEffects(
        current,
        withPreset(edit, look, creative, current),
        look,
        creative,
        accelerated,
        () => {
          if (!live) throw Error('预览已结束')
        },
        null,
        previewSource,
      )
      if (live) setLookResult({ source: edit, preset: look, edit: result.edit })
    }, 180)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [!!original, previewSource, look, scrubbingLook, current, edit, creative, accelerated])
  const generate: Generate = async (title, task) => {
    if (busy.current) return
    busy.current = true
    cancelBatch.current = false
    setProgress(title + ' · 正在本机处理')
    show('analyzing')
    try {
      const result = await task((label) => {
        if (cancelBatch.current) throw Error('已取消')
        setProgress(label)
      })
      if (!cancelBatch.current) setEdit(result, title)
      else say('已取消，保留上次设置')
    } catch (error) {
      say(
        cancelBatch.current
          ? '已取消，保留上次设置'
          : error instanceof Error
            ? error.message
            : '本机处理失败',
      )
    } finally {
      busy.current = false
      setDraft(null)
      close()
    }
  }
  async function applyBatch(
    items: Photo[],
    effects: Effects,
    protect: boolean,
    title: string,
    editFor: (photo: Photo) => Edit,
    after?: () => void,
  ) {
    if (busy.current) return
    busy.current = true
    setProgress(title + ' · 正在本机处理')
    const prepared = new Map<string, Edit>()
    const notices: Set<string>[] = []
    cancelBatch.current = false
    if (needsAnalysis(effects)) show('analyzing')
    else close()
    try {
      for (const [i, p] of items.entries()) {
        const result = await prepareEffects(
          p,
          editFor(p),
          effects,
          protect,
          accelerated,
          (label) => {
            if (cancelBatch.current) throw Error('已取消')
            setProgress(label + ' · ' + (i + 1) + ' / ' + items.length + ' · ' + p.name)
          },
          null,
          p.id === current.id ? previewSource : undefined,
        )
        if (cancelBatch.current) {
          say('已取消，本次参数未应用')
          return
        }
        notices.push(result.issues)
        prepared.set(p.id, result.edit)
      }
      const n = s.commit(title, (p) => (prepared.has(p.id) ? { ...p, edit: prepared.get(p.id)! } : p))
      after?.()
      say(recipeSummary(n, notices))
    } finally {
      busy.current = false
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
    if (comparison) setMode('single')
    setComparison(null)
    place(null)
    selectBrush(null)
  }, [panel, page, lightTab, current?.id])
  const onIncoming = useRef<(files: Source[]) => Promise<unknown>>((files) => s.add(files))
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
        (s.importing ||
          modal === 'export' ||
          exportTask?.kind === 'running' ||
          modal === 'analyzing' ||
          modal === 'match' ||
          modal === 'generation' ||
          modal === 'healing' ||
          modal === 'harmonize' ||
          draft) &&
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
  }, [s.importing, modal, draft, exportTask?.kind])
  function close() {
    if (modal === 'healing') setHealing(undefined)
    show(null)
  }
  function openRepair(mode: HealingMode) {
    if (!current || !processed || notice) return say(notice || '请等照片加载完成')
    setTool('hand')
    setOverlay(false)
    const image = healingInput()
    if (!image) return
    setHealing({ image, mode })
    show('healing')
  }
  function openFlow(mode: FlowMode, options: Omit<FlowEntry, 'mode'> = {}) {
    if (!desktop) return
    if (mode !== 'draw' && current && (!processed || notice)) return say(notice || '请等照片加载完成')
    setTool('hand')
    setLook(null)
    setOverlay(false)
    setBrush(null)
    setFlowEntry(current ? { mode, ...options } : { mode: 'draw' })
    show('generation')
  }
  function view(next: Mode) {
    setComparison(null)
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
    closeLooks()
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
  async function importFiles(files: (Source | File)[], newProject: boolean) {
    if (!files.length || !(await s.add(files, newProject)) || !newProject) return
    setHome(false)
    setMode('single')
    setRef('')
    switchPage('精修')
    setPanel('调色')
  }
  async function openPhotos(folder = false, newProject = false) {
    if (!desktop) {
      file.current?.click()
      return
    }
    try {
      const files = await desktop.pickSources(folder === true)
      await importFiles(files, newProject)
    } catch {
      say('无法读取所选文件或文件夹')
    }
  }
  const copyPhoto = (id: string) => copyPhotos([id])
  async function copyPhotos(ids: string[]) {
    if (busy.current || !ids.length || s.importing) return
    const indexed = new Map(photos.map((p) => [p.id, p]))
    const names = new Set(photos.map((p) => p.name.toLowerCase()))
    const sources = [...new Set(ids)].map((id) => indexed.get(id)).filter((p): p is Photo => !!p)
    if (!sources.length) return
    busy.current = true
    cancelBatch.current = false
    const copies: Photo[] = []
    if (sources.length > 1) show('analyzing')
    try {
      for (const source of sources) {
        if (cancelBatch.current) return
        if (sources.length > 1) setProgress('创建虚拟副本 ' + (copies.length + 1) + ' / ' + sources.length)
        const copy: Photo = {
          ...source,
          id: desktop ? await desktop.copy(source.id) : crypto.randomUUID(),
          copyOf: source.copyOf ?? source.id,
          sourceName: source.sourceName ?? indexed.get(source.copyOf ?? source.id)?.name,
          name: cloneName(source.name, names),
          exported: false,
        }
        if (!desktop && source.sample === undefined)
          await keepFile(copy.id, new File([await loadFile(source.id)], copy.name))
        copies.push(copy)
      }
      if (cancelBatch.current) return
      const added = s.addCopies(
        sources.map((p) => p.id),
        copies,
      )
      if (!added) return say('项目或原照片已改变，未创建副本，请重新选择')
      say(
        copies.length === 1 ? '已创建独立编辑的虚拟副本' : '已创建 ' + copies.length + ' 张副本，可整批撤销',
      )
    } catch {
      say('无法创建副本，请检查原片')
    } finally {
      busy.current = false
      if (sources.length > 1) close()
    }
  }
  function openProjects() {
    setRename(false)
    setName('')
    show('projects')
  }
  function jump(position: number) {
    if (busy.current) return
    setDraft(null)
    setOverlay(false)
    selectBrush(null)
    setLook(null)
    if (comparison) setMode('single')
    setComparison(null)
    place(null)
    s.jump(position)
  }
  function setEdit(e: Edit, title: string) {
    setDraft(null)
    s.change(markManualChanges(current.edit, e), title)
  }
  function paintMask(points: MaskPoint[], done: boolean) {
    if (!brush) return
    const prev = current.edit
    const stroke = { points, mode: brush.mode }
    const e = { ...prev }
    if (brush.layer === 'background' && prev.background) e.background = paintMatte(prev.background, stroke)
    else if (brush.layer === 'garment' && prev.garment) e.garment = paintGarment(prev.garment, stroke)
    else if (typeof brush.layer === 'number' && prev.semantic)
      e.semantic = paintRegion(prev.semantic, brush.layer, stroke)
    else if ((brush.layer === 'guard' || brush.layer === 'freeze') && prev.guard)
      e.guard = paintGuard(prev.guard, stroke, brush.layer === 'freeze')
    else if (brush.layer === 'focus' && prev.lens) e.lens = paintFocus(prev.lens, stroke)
    else return
    const title =
      brush.layer === 'focus'
        ? '修正景深'
        : brush.layer === 'freeze'
          ? brush.mode === 'add'
            ? '冻结区域'
            : '解冻区域'
          : brush.mode === 'add'
            ? '添加选区'
            : '擦除选区'
    if (done) setEdit(e, title)
    else setDraft(e)
  }
  function selectTool(next: Tool) {
    if (next === 'liquify' && tool !== next && desktop) revealPanel('人像')
    setTool(tool === next ? 'hand' : next)
  }
  function revealPanel(next: Panel) {
    if (page !== '精修') switchPage('精修')
    if (desktop && next === '预设') {
      setQuickLooks(true)
      setTool('hand')
      setOverlay(false)
      return
    }
    closeLooks()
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
      if (e.isComposing || e.defaultPrevented || document.querySelector('.lb-dialog[open], .lb-popover'))
        return
      if (e.key === 'Escape' && quickLooks && !modal && !home && !s.importing) {
        closeLooks()
        e.preventDefault()
        return
      }
      const undoChoice =
        (e.ctrlKey || e.metaKey) &&
        /^[zy]$/i.test(e.key) &&
        !(e.target instanceof Element && e.target.closest('dialog'))
      if (
        modal ||
        s.importing ||
        (e.target instanceof HTMLInputElement &&
          e.target.type !== 'range' &&
          !(undoChoice && ['checkbox', 'radio'].includes(e.target.type))) ||
        e.target instanceof HTMLTextAreaElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable) ||
        (e.target instanceof HTMLSelectElement && !undoChoice) ||
        e.altKey
      )
        return
      if (e.target instanceof HTMLInputElement && e.key.startsWith('Arrow')) return
      const k = e.key.toLowerCase(),
        ctrl = e.ctrlKey || e.metaKey
      if (desktop && ctrl && e.shiftKey && /^Digit[0-3]$/.test(e.code)) {
        e.preventDefault()
        const n = Number(e.code.slice(-1))
        if (!n) setHome(true)
        else {
          setHome(false)
          switchPage(tabs[n - 1][0])
        }
        return
      }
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
      if (desktop && ctrl && k === 's' && !e.shiftKey) {
        e.preventDefault()
        if (exportTask) show('export')
        else say('当前没有导出任务 · Shift + E 打开导出设置')
        return
      }
      if (desktop && ctrl && k === 'n' && !e.shiftKey) {
        e.preventDefault()
        openProjects()
        return
      }
      if (!current) return
      if (
        tool === 'crop' &&
        !ctrl &&
        ['x', 'o', 'r', 'enter', 'escape', 'arrowleft', 'arrowright', 'arrowup', 'arrowdown'].includes(k)
      )
        return
      if (ctrl && e.shiftKey && e.code === 'Quote' && filmKeys.current?.(e)) {
        e.preventDefault()
        return
      }
      if (ctrl) {
        if (k === 'a') s.all(visibleIds.current)
        else if (k === 'd') s.all([])
        else if (desktop && k === 'g') switchPage('图库')
        else if (desktop && k === 't') {
          switchPage('精修')
          view('single')
        } else if (desktop && !gallery && ['+', '=', '-', '0', '1'].includes(k)) {
          zoomCommand.current?.(k === '0' ? 'fit' : k === '1' ? 'actual' : k === '-' ? 'out' : 'in')
        } else if (k === "'") copyPhoto(current.id)
        else if (k === 'z' || k === 'y') jump(history.position + (k === 'y' || e.shiftKey ? 1 : -1))
        else if (desktop && k === 'c' && selected.length === 1 && !e.shiftKey) {
          if (window.getSelection()?.toString()) return
          copySource.current = current
          say('已复制修图效果 · 在其他照片上按 Ctrl + V 选择粘贴内容')
        } else if (desktop && k === 'v') {
          if (!copySource.current) say('请先在一张样片上按 Ctrl + C 复制效果')
          else if (!selected.some((id) => id !== copySource.current?.id)) say('请选择其他照片再粘贴效果')
          else show('paste')
        } else if (k === 'c' || (k === 's' && e.shiftKey)) show('sync')
        else if (k === 'e') show('export')
        else return
      } else if (desktop && e.shiftKey && k === 'e') show('export')
      else if (desktop && e.shiftKey && k === 's') {
        if (!e.repeat) quickLooks ? closeLooks() : revealPanel('预设')
      } else if (desktop && gallery && k === 'd') switchPage('精修')
      else if (
        k === 'arrowleft' ||
        k === 'arrowright' ||
        (desktop && !gallery && (k === 'arrowup' || k === 'arrowdown'))
      )
        step(k === 'arrowleft' || k === 'arrowup' ? -1 : 1)
      else if (k === 'escape') {
        if (placing !== null || brush || comparison) {
          setTool('hand')
          if (comparison) view('single')
          e.preventDefault()
          return
        }
        setTool('hand')
        setZen(false)
        s.focus(current.id)
      } else if ((k === 'tab' || k === 'f') && !gallery) setZen((v) => !v)
      else if (e.code === 'Backquote' || k === ' ') setPeek(true)
      else if (filmKeys.current?.(e)) {
        e.preventDefault()
        return
      } else if (k === 'p') s.mark(current.id, { flag: !current.flag })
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
  const batch = useMemo(() => {
    const ids = new Set(selected)
    return photos.filter((p) => ids.has(p.id))
  }, [photos, selected.join()])
  const canEdit = !!current && !!original && !!processed
  const undo = history.position > 0,
    redo = history.position < history.actions.length
  const pageTitle = saved === 'saved' ? '已保存到本机' : saved === 'saving' ? '正在保存' : '仅当前页面'
  const maskProps = canEdit
    ? {
        edit,
        base: current.edit,
        original,
        gpu: accelerated,
        generate,
        open: openModels,
        brush,
        setBrush,
        overlay,
        onOverlay: setOverlay,
        onChange: (e: Edit, title?: string) => (title ? setEdit(e, title) : setDraft(e)),
      }
    : null
  function position(x: number, y: number, done: boolean) {
    if (!current || !original) return
    const base = current.edit
    if (placing === 'white') {
      try {
        const ctx = original.getContext('2d', { willReadFrequently: true })!
        const sample = ctx.getImageData(
          Math.max(0, Math.floor(x * original.width) - 2),
          Math.max(0, Math.floor(y * original.height) - 2),
          5,
          5,
        )
        setEdit(patchValues(base, sampleBalance(sample)), '白平衡取样')
        place(null)
      } catch (error) {
        say(error instanceof Error ? error.message : '请重新取样')
      }
    } else if (placing === 'focus' && base.lens) {
      setEdit({ ...base, lens: pickFocus(base.lens, x, y) }, '点选对焦')
      place(null)
    } else if (typeof placing === 'number' && base.lighting) {
      const next = { ...base, lighting: placeLight(base.lighting, placing, x, y) }
      if (done) setEdit(next, '移动光源')
      else setDraft(next)
    }
  }
  const pin =
    placing === null || creative
      ? undefined
      : {
          kind: typeof placing === 'number' ? ('light' as const) : placing,
          position:
            typeof placing === 'number'
              ? edit.lighting?.lights[placing]
              : placing === 'focus'
                ? edit.lens?.point
                : undefined,
          move: position,
        }
  const detailTools = desktop && canEdit && (
    <DetailPanel
      key={current.id}
      photo={current}
      open={openModels}
      onCrop={() => {
        revealPanel('质感')
        setTool('crop')
      }}
      onChange={(detail) =>
        setEdit(
          { ...current.edit, detail },
          detail ? (detail.model === 'bicubic' ? '经典放大' : 'AI 超清') : '移除超清设置',
        )
      }
    />
  )
  const looks = original && (
    <Looks
      onDismiss={quickLooks ? closeLooks : undefined}
      original={original}
      photo={current}
      presets={library.presets}
      openModels={openModels}
      onReplace={(presets) => s.setLibrary((prev) => ({ ...prev, presets }))}
      onApplySelected={(p) => {
        setLook(null)
        void applyBatch(batch, p, true, '批量应用「' + p.name + '」', (q) => withPreset(q.edit, p, true))
      }}
      onAdd={(preset) => s.setLibrary((prev) => ({ ...prev, presets: [preset, ...prev.presets] }))}
      save={() => show('save')}
      creative={creative}
      preview={setLook}
      previewing={look}
      count={selected.length}
      apply={(p) => {
        setLook(null)
        void applyBatch(creative ? batch : [current], p, creative, '应用「' + p.name + '」', (q) =>
          withPreset(q.edit, p, creative),
        )
      }}
    />
  )
  const rail = (
    <>
      <div className="inspector" key={creative ? 'recipe' : panel}>
        {creative && (
          <div className="creative-switch">
            <button
              className={creativeTab === 'layers' ? 'active' : ''}
              onClick={() => selectCreativeTab('layers')}
            >
              图层
            </button>
            {desktop && (
              <button
                className={creativeTab === 'ai' ? 'active' : ''}
                onClick={() => selectCreativeTab('ai')}
              >
                AI 工具
              </button>
            )}
            <button
              className={creativeTab === 'design' ? 'active' : ''}
              onClick={() => selectCreativeTab('design')}
            >
              批量设计
            </button>
          </div>
        )}
        {creative && creativeTab === 'ai' ? (
          <CreativeTools
            ready={canEdit}
            launch={({ mode, ...options }) => openFlow(mode, options)}
            panel={revealPanel}
            repair={openRepair}
            light={(tab) => {
              setLightTab(tab)
              revealPanel('光影')
            }}
            noise={() => {
              setDetails(true)
              revealPanel('调色')
            }}
            match={() => match(null)}
            detail={detailTools}
          />
        ) : creative && creativeTab === 'layers' ? (
          <Creative
            key={current?.id}
            layers={edit.layers ?? []}
            activeId={activeLayer}
            onSelect={selectLayer}
            onPreview={(layers) => setDraft({ ...current.edit, layers })}
            onChange={(layers, title) => setEdit({ ...current.edit, layers }, title)}
          />
        ) : creative || panel === '预设' ? (
          looks
        ) : panel === '后调色' && processed ? (
          <FinishPanel
            key={current.id}
            image={processed}
            value={edit.finish}
            onPreview={setFinishPreview}
            onChange={(finish, title) => {
              const next = { ...current.edit, finish }
              if (title) setEdit(next, title)
              else setDraft(next)
            }}
          />
        ) : panel === '历史' ? (
          <>
            <div className="panel-title">历史记录</div>
            <div className="log">
              {['打开项目', ...history.actions.map((a) => a.title)]
                .map((title, i) => (
                  <button
                    key={i}
                    onClick={() => jump(i)}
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
        ) : desktop && maskProps && panel === '调色' && processed ? (
          <>
            <DevelopPanel
              key={current.id}
              onMatchColor={() => show('harmonize')}
              onFinish={() => revealPanel('后调色')}
              {...maskProps}
              showDetails={showDetails}
              onShowDetails={() => setDetails(false)}
              photo={current}
              processed={processed}
              sampling={placing === 'white'}
              onLight={(tab) => {
                setLightTab(tab)
                revealPanel('光影')
              }}
              sample={(on) => activatePoint(on ? 'white' : null)}
              compare={comparing === 'baseline'}
              compareClassic={comparing === 'noise'}
              onClassic={(on) => compare('noise', on)}
              onCompare={(on) => compare('baseline', on)}
            />
            <LutPanel
              key={'lut-' + current.id}
              value={edit.lut}
              onChange={(lut, commit) =>
                maskProps.onChange({ ...current.edit, lut }, commit ? '滤镜 · LUT' : undefined)
              }
            />
          </>
        ) : desktop && maskProps && panel === '光影' ? (
          <>
            <nav className="scene-tabs" aria-label="光影工具">
              <button aria-pressed={lightTab === 'lighting'} onClick={() => setLightTab('lighting')}>
                <SunMedium size={15} />
                光影重塑
              </button>
              <button aria-pressed={lightTab === 'lens'} onClick={() => setLightTab('lens')}>
                <Aperture size={15} />
                镜头虚化
              </button>
            </nav>
            {lightTab === 'lighting' ? (
              <LightingPanel
                key={current.id}
                {...maskProps}
                prepare={(settings, report, refresh) =>
                  lightEdit(
                    async () => maskProps.original,
                    current.edit,
                    settings,
                    accelerated,
                    report,
                    refresh,
                  )
                }
                depthAvailable={hasDepth(edit)}
                matteAvailable={hasMatte(edit)}
                facesAvailable={installed('face') || !!edit.portrait?.landmarks.faces.length}
                placing={typeof placing === 'number' ? placing : null}
                onPlace={activatePoint}
                compare={comparing === 'light'}
                onCompare={(on) => compare('light', on)}
                settings={() => openModels([], 'depth')}
                openModels={(kind) =>
                  openModels(
                    kind === 'faces'
                      ? ['face']
                      : preferred(kind === 'matte' ? 'cutout' : 'depth').selected.requires,
                  )
                }
              />
            ) : (
              <LensPanel
                key={current.id}
                {...maskProps}
                picking={placing === 'focus'}
                onPick={(on) => activatePoint(on ? 'focus' : null)}
              />
            )}
          </>
        ) : desktop && panel === '人像' && canEdit && maskProps ? (
          <>
            <GuardPanel
              key={current.id}
              {...maskProps}
              compare={comparing === 'guard'}
              onCompare={(on) => compare('guard', on)}
            />
            <PortraitWorkspace
              faceControls={faceBoxes.controls}
              open={openModels}
              generate={generate}
              compare={comparing === 'repair'}
              onCompare={(on) => compare('repair', on)}
              compareTone={comparing === 'tone'}
              onCompareTone={(on) => compare('tone', on)}
              onMatch={match}
              key={current.id + ':' + edit.rotation + ':' + edit.mirror + ':' + reload}
              gpu={accelerated}
              original={original}
              edit={edit}
              base={current.edit}
              onChange={(e, title) => (title ? setEdit(e, title) : setDraft(e))}
              onRepair={() => setTool('heal')}
            />
          </>
        ) : panel === '衣物' && desktop && maskProps ? (
          <GarmentPanel
            key={current.id}
            {...maskProps}
            onGenerate={() => openFlow('edit', { initialTemplate: '服装换色' })}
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
        ) : panel === '背景' && desktop && maskProps ? (
          <BackgroundPanel key={current.id} {...maskProps} />
        ) : panel === '局部' ? (
          <>
            {desktop && maskProps && <SemanticPanel key={current.id} {...maskProps} />}
            <LocalPanel
              value={edit.local}
              overlay={overlay === true}
              onOverlay={(on) => {
                selectBrush(null)
                setOverlay(on)
              }}
              onChange={(local, commit) => {
                const e = { ...current.edit, local }
                if (commit) setEdit(e, '局部调色')
                else setDraft(e)
              }}
            />
          </>
        ) : canEdit && panel === '混色' ? (
          <MixPanel
            edit={edit}
            processed={processed}
            onChange={(e, done) => (done ? setEdit(e, 'HSL 混色') : setDraft(e))}
          />
        ) : (
          canEdit && (
            <>
              <Adjust
                original={original}
                processed={processed}
                edit={edit}
                sharpness={
                  desktop
                    ? {
                        legacy: !!current.edit.values.sharpness,
                        open: () => {
                          setDetails(true)
                          revealPanel('调色')
                        },
                      }
                    : undefined
                }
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
              {panel === '质感' && detailTools}
              {panel === '调色' && (
                <LutPanel
                  key={current.id}
                  value={edit.lut}
                  onChange={(lut, commit) => {
                    const e = { ...current.edit, lut }
                    if (commit) setEdit(e, '滤镜 · LUT')
                    else setDraft(e)
                  }}
                />
              )}
            </>
          )
        )}
      </div>
      {quickLooks && !creative && (
        <section className="inspector look-shelf" aria-label="快捷预设">
          {looks}
        </section>
      )}
      {creative && creativeTab === 'layers' ? (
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
          <button onClick={() => show('sync')} title="Ctrl + Shift + S">
            <CopyCheck size={15} />
            同步到选中图片
          </button>
        </div>
      )}
      {!creative && (
        <nav className="panel-rail">
          {panels
            .filter(([name]) => desktop || (name !== '背景' && name !== '光影' && name !== '衣物'))
            .map(([name, Icon]) => (
              <button
                key={name}
                className={(quickLooks ? name === '预设' : panel === name) ? 'active' : ''}
                onClick={() => (name === '预设' && quickLooks ? closeLooks() : revealPanel(name))}
              >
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
        if (!modal && !s.importing && e.dataTransfer.types.includes('Files')) setDragging(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        if (!modal && !s.importing) {
          const files = Array.from(e.dataTransfer.files)
          if (desktop)
            desktop
              .dropped(files)
              .then((sources) => importFiles(sources, home))
              .catch(() => say('无法导入拖放的文件'))
          else importFiles(files, home)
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
          void importFiles(Array.from(e.target.files ?? []), home)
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
          {desktop && <ModelButton open={openModels} />}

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
          {desktop && (
            <button
              className="is-settings"
              onClick={() => show('settings')}
              aria-label="设置"
              title="设置 · 主题、性能和关于"
            >
              <Settings2 size={18} />
            </button>
          )}
          <button title="快捷键与帮助" onClick={() => show('help')} aria-label="快捷键">
            <Keyboard size={19} />
          </button>
          <i />
          <button
            onClick={() => jump(history.position - 1)}
            title="撤销 Ctrl + Z"
            aria-label="撤销"
            disabled={!undo}
          >
            <Undo2 size={18} />
          </button>
          <button
            onClick={() => jump(history.position + 1)}
            title="重做 Ctrl + Y"
            aria-label="重做"
            disabled={!redo}
          >
            <Redo2 size={18} />
          </button>
          <ExportAction count={selected.length} task={exportTask} onClick={() => show('export')} />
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
          {desktop && (
            <button className="is-intensive" onClick={() => openFlow('draw')}>
              <Workflow size={16} />
              文字生成图片
            </button>
          )}
        </div>
      ) : (
        <main className={'work' + (gallery ? ' gallery' : quickLooks && !creative ? ' quick-looks' : '')}>
          {!gallery && (
            <>
              <div className="tools">
                <button onClick={() => openPhotos()} title="Ctrl + O">
                  <ImagePlus />
                  导入
                </button>
                <i />
                <button
                  onClick={() => (tool === 'crop' ? setCropGuides : setGuides)((v) => !v)}
                  className={(tool === 'crop' ? cropGuides : guides) ? 'active' : ''}
                >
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
                {desktop && (
                  <>
                    <button onClick={() => openRepair('patch')} title="选择样本，融合目标位置的明暗">
                      <Lasso />
                      修补
                    </button>
                    <button onClick={() => openRepair('clone')} title="按住 Alt 选取来源">
                      <Stamp />
                      仿制图章
                    </button>
                    <button onClick={() => openRepair('remove')} title="从周围取样修复，不使用扩散模型">
                      <Eraser />
                      智能消除
                    </button>
                    <button
                      className="is-gen-tool is-intensive"
                      aria-label="生成工作流"
                      onClick={() => openFlow('fill')}
                      title="涂抹要移除或替换的范围，使用本机模型填充"
                    >
                      <Workflow />
                      生成填充
                    </button>
                  </>
                )}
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
                <button
                  aria-expanded={quickLooks}
                  className={quickLooks ? 'active' : ''}
                  onClick={() => (quickLooks ? closeLooks() : revealPanel('预设'))}
                >
                  <Layers />
                  预设
                </button>
                <i />
                <button onClick={() => setZen(true)} title="Tab">
                  <Maximize />
                  专注
                </button>
              </div>
              <div
                className={
                  'stage' +
                  (current.transparent || edit.background?.mode === 'transparent' ? ' show-alpha' : '')
                }
              >
                {canEdit ? (
                  <Viewer
                    faceBoxes={faceBoxes.layer?.source === original ? faceBoxes.layer : undefined}
                    zoomCommand={zoomCommand}
                    key={current.id}
                    original={before ?? original}
                    edited={processed}
                    alternative={alternative}
                    alternativeLabel={labels?.[0]}
                    effectLabel={labels?.[1]}
                    pin={pin}
                    guides={tool === 'crop' ? cropGuides : guides}
                    onCropGuides={setCropGuides}
                    layers={edit.layers}
                    onLayerDrag={
                      creative && creativeTab === 'layers'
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
                    crop={tool === 'crop' ? edit.crop : preview.crop}
                    revision={0}
                    mode={mode}
                    tool={tool}
                    showOriginal={peek}
                    onCrop={(crop) => {
                      setEdit({ ...edit, crop }, '裁剪')
                      setTool('hand')
                    }}
                    onCancel={() => setTool('hand')}
                    onPaint={brush && !creative ? paintMask : undefined}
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
                      <MissingOriginal
                        key={current.id}
                        photo={current}
                        refresh={() => setReload((v) => v + 1)}
                        notify={say}
                      />
                    ) : (
                      <LoaderCircle />
                    )}
                  </div>
                )}
                {notice && !error && (
                  <div className="stage-progress" role="status">
                    {notice.startsWith('正在') && <LoaderCircle size={14} />}
                    {notice}
                    {retryNoise && <button onClick={retryNoise}>重试</button>}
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
              projectId={project.id}
              sourceRevision={reload}
              shortcuts={filmKeys}
              onCommitMarks={(ids, patch, title) => {
                const chosen = new Set(ids)
                return s.commit(title, (p) => (chosen.has(p.id) ? { ...p, ...patch } : p))
              }}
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
              onRenameCopy={s.renameCopy}
              onCopyMany={copyPhotos}
              onCull={() => show('cull')}
              onFolder={() => openPhotos(true)}
              onRemove={(ids) => {
                if (
                  exportTask &&
                  exportTask.kind !== 'done' &&
                  exportTask.photoIds.some((id) => ids.includes(id))
                ) {
                  say('这些照片仍在导出任务中，请先完成或结束任务')
                  return
                }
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
          {home ? '松开以新建本地项目' : '松开以添加到「' + project.name + '」'}
        </div>
      )}
      {home && (
        <ProjectHome
          library={library}
          open={openProject}
          onImport={(folder) => void openPhotos(folder, true)}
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
          trash={(id, trashed) => {
            if (trashed && exportTask?.projectId === id && exportTask.kind !== 'done') {
              window.alert('此项目仍有导出任务，请先完成或结束任务')
              return
            }
            s.setLibrary((prev) => ({
              ...prev,
              projects: prev.projects.map((p) => (p.id === id ? { ...p, trashed } : p)),
            }))
          }}
          onHelp={() => show('help')}
        />
      )}
      {(modal === 'analyzing' || !!s.importing) && (
        <dialog
          className="blocker"
          ref={blocker}
          aria-label="正在本机处理"
          onCancel={(e) => {
            e.preventDefault()
            if (modal === 'analyzing') cancelProcessing()
          }}
        >
          <LoaderCircle />
          <span aria-live="polite">{s.importing || progress}</span>
          {modal === 'analyzing' && (
            <button className="primary" onClick={cancelProcessing} disabled={cancelBatch.current}>
              取消
            </button>
          )}
        </dialog>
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
              .map((p) => {
                const cover = p.photos.find((x) => x.id === p.current) ?? p.photos[0]
                return (
                  <button key={p.id} onClick={() => openProject(p.id)}>
                    {cover ? (
                      <Thumbnail thumb={cover.thumb} edit={cover.edit} gallery={false} />
                    ) : (
                      <FolderOpen />
                    )}
                    <span>{p.name}</span>
                    <small>{p.photos.length} 张</small>
                    {project.id === p.id && <Check size={15} />}
                  </button>
                )
              })}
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
              data-initial-focus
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
          onModels={() => openModels(['face', 'yunet'])}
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
            shortcuts={
              desktop
                ? {
                    settings: () => show('settings'),
                    performance: () => show('performance'),
                    device: () => show('device'),
                    models: () => openModels([], 'generation'),
                    objectPicker: () => openModels(['sam-encoder', 'sam-decoder']),
                    draw: () => openFlow('draw'),
                    ...(current
                      ? {
                          export: () => show('export'),
                          sync: () => show('sync'),
                          crop: () => {
                            switchPage('精修')
                            setTool('crop')
                            close()
                          },
                          edit: () => openFlow('edit'),
                          insert: () => openFlow('insert'),
                          fill: () => openFlow('fill'),
                          ...creativeActions(({ mode, ...options }) => openFlow(mode, options)),
                          extend: () => openFlow('extend'),
                          background: () => openFlow('background'),
                          patch: () => openRepair('patch'),
                          clone: () => openRepair('clone'),
                          remove: () => openRepair('remove'),
                          harmonize: () => show('harmonize'),
                        }
                      : {}),
                  }
                : undefined
            }
            photos={photos}
            onFocus={(id) => {
              s.focus(id)
              switchPage('精修')
              close()
            }}
            onAlgorithms={(feature) => openModels([], feature)}
            onPanel={(p, term) => {
              if (p === '调色' && /降噪|去噪|噪点|杂色|彩斑|彩噪|高感人像|锐化|细节/.test(term))
                setDetails(true)
              if (p === '光影') setLightTab(/镜头|虚化|景深|光斑/.test(term) ? 'lens' : 'lighting')
              if (p === '人像' && /匹配|同一人|跨照/.test(term) && current) {
                match(null)
                return
              }
              revealPanel(p)
              close()
            }}
          />
        </Popup>
      )}
      {modal === 'healing' && current && healing && (
        <HealingDialog
          image={healing.image}
          mode={healing.mode}
          strokes={current.edit.healing ?? []}
          onClose={close}
          onApply={(strokes) => {
            setEdit({ ...current.edit, healing: strokes.length ? strokes : undefined }, '修补与消除')
            close()
          }}
        />
      )}
      {modal === 'harmonize' && current && (
        <HarmonizeDialog
          current={current}
          photos={photos}
          selected={selected}
          onClose={close}
          onApply={(items) => {
            const next = new Map(items.map((x) => [x.id, x.edit]))
            const count = s.commit('多图色彩统一', (p) =>
              next.has(p.id) ? { ...p, edit: next.get(p.id)! } : p,
            )
            close()
            say('已统一 ' + count + ' 张照片，可整批撤销')
          }}
        />
      )}
      {modal === 'generation' && desktop && (
        <GenerationDialog
          photo={current}
          image={processed ?? undefined}
          {...flowEntry}
          onLayer={(layer) => {
            if (!current) return
            setEdit({ ...current.edit, layers: [...(current.edit.layers ?? []), layer] }, '添加透明图层')
            selectLayer(layer.id)
            selectCreativeTab('layers')
            switchPage('创意')
            setMode('single')
            close()
          }}
          gpu={accelerated}
          onClose={close}
          onAdd={async (source) => {
            close()
            setHome(false)
            setMode('single')
            switchPage('精修')
            setPanel('调色')
            await s.add([source])
          }}
        />
      )}
      {modal === 'match' && current && (
        <MatchDialog
          photos={photos}
          current={current}
          selected={selected}
          sourceFace={matchFace}
          gpu={accelerated}
          openModels={openModels}
          onClose={close}
          onSelect={(ids) => s.focus(current.id, ids)}
          onApply={(edits, message) => {
            s.commit('按人物同步', (p) => (edits.has(p.id) ? { ...p, edit: edits.get(p.id)! } : p))
            say(message)
          }}
        />
      )}
      {modal === 'models' && (
        <ModelCenter
          photo={current}
          original={before ?? original ?? undefined}
          gpu={accelerated}
          feature={modelFeature}
          suggested={suggested}
          close={close}
        />
      )}
      {(modal === 'settings' || modal === 'performance') && desktop && (
        <Popup title="设置" close={close}>
          <Settings initial={modal === 'performance' ? '性能' : '外观'} manage={() => show('device')} />
        </Popup>
      )}
      {modal === 'device' && (
        <Popup title="硬件加速" close={close}>
          <button className="device-settings-link" onClick={() => show('performance')}>
            生成模型性能设置
          </button>
          <div className="device-info">
            <b>{accelerated ? 'GPU 加速已启用' : 'CPU 处理'}</b>
            <p>{device.renderer || '未检测到可用显卡'}</p>
            {Object.entries(inferenceStats).map(([k, v]) => (
              <p key={k}>
                {
                  {
                    faces: '合照增强',
                    matte: '精细抠图',
                    blemish: 'AI 祛瑕',
                    tone: 'AI 匀肤',
                    detail: 'AI 超清',
                    identity: '人物匹配',
                    depth: '场景深度',
                    denoise: 'AI 降噪',
                  }[k]
                }{' '}
                · {v.backend} · {v.ms} ms {v.fallback ? '（显卡不可用，已回退）' : ''}
              </p>
            ))}
            <button className="primary" style={{ padding: '6px 12px' }} onClick={() => openModels()}>
              管理本地模型
            </button>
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
              人脸、姿态和智能选区优先使用 WebGL。AI
              祛瑕、匀肤、合照增强、人物匹配、精细抠图、深度、降噪和超清优先使用 DirectML，失败时改用 CPU。
              GPU 也支持基础调色、HSL、锐化和柔肤。传统祛瑕、几何形变、RAW 解码、局部调色和编码由 CPU 完成。
            </p>
            <p>
              当前使用
              {desktop?.compact
                ? '节省内存 · 2048 像素预览 · 48 MiB 预览缓存'
                : '标准模式 · 3072 像素预览 · 112 MiB 预览缓存'}
              。识别按需启动，导出逐张处理。
            </p>
            {desktop && (
              <>
                <label>
                  内存模式
                  <select
                    aria-label="内存模式"
                    value={memory}
                    onChange={(e) => {
                      const value = e.target.value as MemoryProfile
                      setMemoryError(false)
                      desktop
                        ?.setMemoryProfile(value)
                        .then(setMemory)
                        .catch(() => setMemoryError(true))
                    }}
                  >
                    <option value="auto">自动 · 根据物理内存</option>
                    <option value="compact">节省显存与内存</option>
                    <option value="standard">标准模式</option>
                  </select>
                </label>
                <small role="status">
                  {memoryError
                    ? '无法保存设置，请检查本机目录权限。'
                    : memory !== desktop.memoryProfile
                      ? '已保存，重新打开软件后生效。'
                      : '节省模式缩小预览并及时释放不用的模型，不降低导出尺寸。'}
                </small>
              </>
            )}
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
      {(modal === 'sync' || modal === 'save' || modal === 'paste') && (
        <SyncDialog
          selectedPerson={modal === 'save' ? faceBoxes.controls.memory.current?.person : undefined}
          original={modal === 'save' ? (original ?? undefined) : undefined}
          paste={modal === 'paste'}
          presets={library.presets}
          save={modal === 'save'}
          layersOnly={
            creative && creativeTab === 'layers' && modal === 'sync' && !!current.edit.layers?.length
          }
          current={syncFrom}
          photos={photos}
          selected={selected}
          onSave={(preset) => {
            s.setLibrary((prev) => ({
              ...prev,
              presets: [{ ...preset, name: uniquePresetName(preset.name, prev.presets) }, ...prev.presets],
            }))
            close()
            say('已保存至「预设 · 我的」')
          }}
          onClose={close}
          onSync={(ids, fields, protect, withMixer, withCurves, withLocal, withLayers, effects) => {
            const targets = new Set(ids)
            void applyBatch(
              photos.filter((p) => targets.has(p.id) && p.id !== syncFrom.id),
              effects,
              protect,
              (modal === 'paste' ? '粘贴效果到 ' : '批量同步 ') + ids.length + ' 张',
              (p) =>
                syncEdit(
                  syncFrom.edit,
                  p.edit,
                  fields,
                  protect,
                  withMixer,
                  withCurves,
                  withLocal,
                  withLayers,
                ),
              () => s.focus(modal === 'paste' && !targets.has(current.id) ? ids[0] : current.id, ids),
            )
          }}
        />
      )}
      {(modal === 'export' || exportTask) && (
        <ExportDialog
          items={batch}
          presets={library.presets}
          accelerated={accelerated}
          projectId={project.id}
          projectName={project.name}
          open={modal === 'export'}
          onTask={setExportTask}
          onMinimize={close}
          render={(p, edge, detail, noise, source) => outputFor(p, edge, false, detail, noise, source)}
          previewSource={detailSource}
          onModels={(id) => openModels([id])}
          onClose={close}
          onExported={s.exported}
        />
      )}
    </div>
  )
}
