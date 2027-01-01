import { toolHistory } from '../features/editor/toolLabels'
import { shortcut, tr } from '../i18n/index'
import { displayDemand } from '../engine/displayDemand'
import { windowGrade } from '../engine/nativeWindow'
import { useEffect, useState, useRef, useMemo, useLayoutEffect } from 'react'
import { useLookApplication } from './useLookApplication'
import PanelRail from '../features/editor/PanelRail'
import { Help, Popup } from './Help'
import { usePhoto, type Comparison } from './usePhoto'
import DevelopFolds from '../features/develop/DevelopFolds'
import DevelopPanel from '../features/develop/DevelopPanel'
import GuardPanel from '../features/guard/GuardPanel'
import LightingPanel from '../features/lighting/LightingPanel'
import LensPanel from '../features/lighting/LensPanel'
import MatchDialog from '../features/matching/MatchDialog'
import FinishPanel from '../features/finishing/FinishPanel'
import HarmonizeDialog from '../features/harmonize/HarmonizeDialog'
import { planSpot } from '../engine/healing/spot'
import HealingDialog from '../features/healing/HealingDialog'
import type { HealingMode } from '../engine/healing/stroke'
import { uniquePresetName } from '../core/presetFiles'
import { cloneName } from '../core/photoHistory'
import GenerationDialog from '../features/generation/GenerationDialog'
import { useHasPendingEdit } from './pendingEdit'
import { usePreferences } from '../features/appearance/Updates'
import Settings, { type SettingsPage } from '../features/appearance/Settings'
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
  Settings2,
  Wallpaper,
  Undo2,
  Redo2,
  CircleHelp,
  Plus,
  ImagePlus,
  HardDrive,
  FolderOpen,
  Pencil,
  Check,
  Workflow,
  Shirt,
  Contrast,
  Minimize,
  SlidersHorizontal,
  ScanFace,
  Aperture,
  History,
  Layers,
  Images,
  CopyCheck,
  LoaderCircle,
  CircleCheck,
  BookImage,
  Palette,
  ChartSpline,
  Blend,
  Search,
  Home,
  SunMedium,
} from 'lucide-react'
import './studio.css'
import { useAutoGuard } from '../features/guard/useAutoGuard'
import Toolbox, { type ToolboxAction } from '../features/workspace/Toolbox'
import PanelDock from '../features/workspace/PanelDock'
import { Grip, Divider, DropPreview } from '../features/workspace/Dock'
import { LayoutButton, LayoutMenu } from '../features/workspace/LayoutMenu'
import { useWorkspace } from '../features/workspace/useWorkspace'
import { isSide } from '../features/workspace/layout'
import { discardSources, useStudio } from './useStudio'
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
} from '../core/model'
import { prepareEffects, needsAnalysis, type Effects } from '../features/editor/recipe'
import { recipeSummary } from '../features/presets/feedback'
import { detailSource } from '../features/export/DetailPanel'
import { outputFor, read, resize, samples, setHardware } from '../engine/render'
import { exposureRepair } from '../engine/develop/exposureRepair'
import { flush, loadFile, keepFile, knownPresets, restoreLibrary } from '../platform/storage'
import { desktop, type Source, type MemoryProfile } from '../platform/desktop'
import { gpuInfo } from '../engine/gpu'
import ModelCenter, { useModels, type OpenModels } from '../features/models/ModelCenter'
import { initModels, models as modelLibrary } from '../platform/models'
import VisionDevice from '../features/appearance/VisionDevice'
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
import LayerPanel from '../features/layers/LayerPanel'
import { applyMark, kept, setFavorite } from '../features/library/selection'
import { generationActions } from '../features/generation/shortcuts'
import Culling from '../features/library/CullingDialog.tsx'

import { NewProject } from '../features/library/NewProject'
import { ProjectHome, SearchTools, projectTitle } from '../features/library/ProjectHome'
import { MissingOriginal } from '../features/library/MissingOriginal'
import './windows.css'
import Viewer, { type ViewCommand } from '../features/editor/Viewer'
import Filmstrip from '../features/library/Filmstrip'
import { Thumbnail } from '../features/library/Thumbnail'
import PhotoCanvas from '../features/editor/PhotoCanvas'
import ExportDialog, { ExportAction, type ExportTask } from '../features/export/ExportDialog'
import SyncDialog from '../features/editor/SyncDialog'
import { Adjust, Looks, MixPanel, type Panel } from '../features/editor/Adjust'
import '../features/workspace/workspace.css'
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
  | 'cull'
  | 'search'
  | null
const panels = [
  ['调色', SlidersHorizontal],
  ['人像', ScanFace],
  ['衣物', Shirt],
  ['混色', Palette],
  ['曲线', ChartSpline],
  ['局部', Blend],
  ['背景', Wallpaper],
  ['光影', SunMedium],
  ['后调色', Contrast],
  ['图层', Layers],
  ['历史', History],
] as const

export function Studio({ initial, persistent }: { initial: Library; persistent: boolean }) {
  const s = useStudio(initial, persistent)
  const prefs = usePreferences()
  const panelBusy = useHasPendingEdit()
  const { project, library, current, photos, selected, saved, history, say } = s
  const [gallery, setGallery] = useState(false)
  const [presetScopeEmpty, setPresetScopeEmpty] = useState(false)
  const [filmReveal, revealFilm] = useState<{ all: boolean }>()
  const [panel, setPanel] = useState<Panel>('调色')
  const models = useModels()
  const [showGuard, requestGuard] = useState(false)
  const [revealTerm, setRevealTerm] = useState<string>()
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
  // The editor keeps its existing shortcuts. Model management is the same
  // settings page whether opened from a tool or from the Settings button.
  const [settingsPage, setSettingsPage] = useState<SettingsPage>()
  function openSettings(page: SettingsPage = '外观') {
    setSettingsPage(page)
    show('settings')
  }
  const backToSettings = settingsPage ? () => show('settings') : undefined
  const [healing, setHealing] = useState<{ image: HTMLCanvasElement; mode: HealingMode }>()
  const [flowEntry, setFlowEntry] = useState<FlowEntry>({ mode: 'edit' })
  const [suggested, suggest] = useState<ModelId[]>([])
  const [modelFeature, setModelFeature] = useState<string>()
  const [modelsChecked, setModelsChecked] = useState(false)
  const openModels: OpenModels = (ids = [], feature) => {
    setSettingsPage((page) => page ?? (feature === 'generation' ? '常用模型' : '性能'))
    setModelFeature(feature)
    suggest(ids)
    show('models')
  }
  useEffect(() => {
    if (!desktop) return
    let live = true
    void initModels().then((ids) => {
      if (live) setModelsChecked(true)
      // Never replace an active task or start a transfer from installer state.
      if (!live || (!ids.length && modelLibrary().initialMode !== 'choose') || document.querySelector('dialog[open]')) return
      if (modelLibrary().initialMode === 'custom') openModels(ids)
      else openSettings('常用模型')
    })
    return () => { live = false }
  }, [])
  const [removing, setRemoving] = useState<string[]>([])
  const [exportTask, setExportTask] = useState<ExportTask | null>(null)
  const [draft, setDraft] = useState<Edit | null>(null)
  const [finishPreview, setFinishPreview] = useState<Edit['finish'] | null>(null)
  const [progress, setProgress] = useState('')
  const cancelBatch = useRef(false)
  const busy = useRef(false)
  const blocker = useRef<HTMLDialogElement>(null)
  const [archiving, setArchiving] = useState(false)
  useLayoutEffect(() => {
    const node = blocker.current
    if (!node) return
    node.showModal()
    return () => node.close()
  }, [modal, !!s.importing, archiving])
  function cancelProcessing() {
    if (cancelBatch.current) return
    cancelBatch.current = true
    setProgress(tr('正在取消…'))
    void desktop?.inferenceStop().catch(() => {})
  }
  function closeLooks() {
    looksJob.cancel()
    ws.toggleShelf(false)
  }
  const [peek, setPeek] = useState(false)
  const [zen, setZen] = useState(false)
  const [guides, setGuides] = useState(false)
  const [cropGuides, setCropGuides] = useState(true)
  // The fitted frame already contains the crop and overlays. Histograms
  // exclude overlays, whereas the export dialog shows the complete photo.
  const [reportedFit, setFitFrame] = useState<HTMLCanvasElement>()
  const fitted = reportedFit?.width && reportedFit.height ? reportedFit : undefined
  const fitHistogram = current?.edit.layers?.length ? undefined : fitted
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
  const [showHome, setHome] = useState(false)
  const home = showHome || !!library.projectFiles?.standby
  const presetStatus = library.projectFiles?.presetStatus
  useEffect(() => {
    if (!home && presetStatus) say(presetStatus === 'partial'
      ? tr('部分预设或预览不可用，原记录已保留') : tr('个人预设暂不可用，项目可正常保存'))
  }, [home, presetStatus, say])
  const [creation, setCreation] = useState<{
    name: string; directory: string; photos: Photo[]; finish: (result?: Library) => void
  }>()
  const changing = useRef(false)
  const separate = library.projectFiles && !library.projectFiles.legacy
  const device = gpuInfo()
  // ONNX runs in the native worker independently of the preview's WebGL context.
  const accelerated = hardware && (!!desktop || device.available)
  const noise = current?.edit.develop
  const model = noise?.neural ? models.state[noise.model ?? 'denoise'] : undefined
  const renderSettings = useMemo(() => ({ hardware, accelerated, model }), [hardware, accelerated, model])
  const [projectName, setName] = useState('')
  const [rename, setRename] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [referenceId, setRef] = useState('')
  const [reference, setReference] = useState<HTMLCanvasElement>()
  const file = useRef<HTMLInputElement>(null)
  const visibleIds = useRef<string[]>([])
  const filmKeys = useRef<((e: KeyboardEvent) => boolean) | null>(null)
  const stage = useRef<HTMLDivElement>(null)
  const displayEdge = useRef(0)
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
  const docked = !gallery && !zen
  const ws = useWorkspace(!!current && docked && !home, say)
  const { layout, grid } = ws
  const quickLooks = ws.looks && !gallery
  const applyToSelection = !presetScopeEmpty && selected.length > 1
  const pinned = grid.dual && layout.presets !== 'auto'
  const layersOpen = panel === '图层' && (!quickLooks || grid.dual) && !grid.panelCollapsed && docked
  useLayoutEffect(() => {
    if (grid.panelCollapsed && !gallery && !zen) {
      if (brush || placing !== null) setTool('hand')
      if (overlay) setOverlay(false)
    }
  }, [grid.panelCollapsed, gallery, zen])
  const edit = draft ?? current?.edit ?? blank()
  const faceBoxes = useFaceBoxes(
    current?.id,
    !gallery &&
      panel === '人像' &&
      tool === 'hand' &&
      !brush &&
      placing === null &&
      !overlay &&
      !zen &&
      !home &&
      (!quickLooks || grid.dual) &&
      !grid.panelCollapsed &&
      !modal &&
      !s.importing,
  )
  const preview = useMemo(
    () =>
      finishPreview !== null && panel === '后调色' && !gallery ? { ...edit, finish: finishPreview } : edit,
    [edit, panel, gallery, finishPreview],
  )
  const comparing: Comparison =
    mode === 'compare' &&
    !gallery &&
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
  // While a native window is actually visible, only its worker needs the
  // slider drafts. The normal workspace still owns the committed edit.
  const [windowId, setWindowId] = useState<string>()
  const grading = current && preview === edit && windowGrade({ edit, sample: current.sample })
  const hold = grading && draft && windowId === current.id && !overlay && !comparing
  const {
    original,
    before,
    processed,
    prepareFrame,
    previewSource,
    error,
    alternative,
    notice,
    retryNoise,
    precisionStatus,
    precisionWarning,
    precisionPending,
    fitColorReady,
    precisionFailed,
    healingInput,
    prepareSpot,
  } = usePhoto(
    current,
    hold ? current.edit : preview,
    !!draft && !hold,
    accelerated,
    !gallery ? overlay : false,
    reload,
    comparing,
    s.onCameraReady,
    !gallery && !home,
    {
      photos,
      visibleIds,
      displayEdge,
      project: project.id,
      idle:
        !draft && !modal && !s.importing && !s.backgroundImport && exportTask?.kind !== 'running' &&
        !panelBusy && !quickLooks && !finishPreview && !busy.current && tool === 'hand' && mode === 'single',
    },
  )
  // A failed high-depth source has already switched to the standard frame.
  // Automatic detail must follow the same rendering decision.
  const inspectionPhoto = useMemo(
    () => precisionFailed && current ? { ...current, precisionSource: undefined } : current,
    [current, precisionFailed],
  )
  useEffect(() => {
    if (comparison && !comparing) {
      setComparison(null)
      if (mode === 'compare') setMode('single')
    }
  }, [comparison, comparing, mode])
  const editing = docked && !home && !s.importing && !draft
  const canUseLooks = editing && !modal
  const looksJob = useLookApplication({
    studio: s,
    gpu: accelerated,
    previewSource,
    prepareFrame,
    // Opening settings to check an update must not cancel an active batch.
    editing: editing && (!modal || modal === 'settings') && !presetScopeEmpty,
    clearOverlay: () => setOverlay(false),
  })
  const presetPasteEnabled = quickLooks && !!original && canUseLooks && !ws.menu && !looksJob.pending
  function pasteEffects() {
    if (error || !desktop || !copySource.current) return false
    if (!selected.some((id) => id !== copySource.current?.id)) say(tr('请选择其他照片再粘贴效果'))
    else show('paste')
    return true
  }
  const generate: Generate = async (title, task) => {
    if (busy.current) return
    busy.current = true
    cancelBatch.current = false
    setProgress(tr('{0} · 正在本机处理', toolHistory(title)))
    show('analyzing')
    try {
      const result = await task((label) => {
        if (cancelBatch.current) throw Error('已取消')
        setProgress(label)
      })
      if (!cancelBatch.current) setEdit(result, title)
      else say(tr('已取消，保留上次设置'))
    } catch (error) {
      say(
        cancelBatch.current
          ? tr('已取消，保留上次设置')
          : error instanceof Error
            ? tr(error.message)
            : tr('本机处理失败'),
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
    setProgress(tr('{0} · 正在本机处理', toolHistory(title)))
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
            setProgress(tr(label) + ' · ' + (i + 1) + ' / ' + items.length + ' · ' + p.name)
          },
          null,
          p.id === current.id ? previewSource : undefined,
        )
        if (cancelBatch.current) {
          say(tr('已取消，本次参数未应用'))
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
        .catch(() => say(tr('无法读取参考图')))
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
  }, [panel, gallery, lightTab, current?.id])
  const onIncoming = useRef<(files: Source[]) => Promise<unknown>>((files) => s.add(files))
  onIncoming.current = async (files) => {
    if (modal || s.importing || s.backgroundImport || creation || changing.current) {
      discardSources(files)
      say(tr('请先完成当前操作，再导入照片'))
      return
    }
    await importFiles(files, home)
  }
  const [incomingProject, setIncomingProject] = useState<string>()
  useEffect(() => {
    if (!incomingProject || modal || creation || s.importing || s.backgroundImport || archiving) return
    setIncomingProject(undefined)
    void fileAction('incoming', undefined, incomingProject)
  }, [incomingProject, modal, creation, s.importing, s.backgroundImport, archiving])
  useEffect(() => {
    if (!desktop) return
    const opened = desktop.onProject?.(setIncomingProject)
    const unsubscribe = desktop.onOpen((files) => onIncoming.current(files))
    return () => { unsubscribe(); opened?.() }
  }, [])
  const ready = useRef(false)
  useEffect(() => {
    // Delay queued shell photos until the first-run model chooser is finished.
    if (desktop && modelsChecked && !modal && !ready.current) {
      ready.current = true
      desktop.ready()
    }
  }, [modelsChecked, modal])
  useEffect(() => {
    if (!home || !separate || !desktop?.project) return
    let live = true
    async function refresh() {
      if (changing.current) return
      const result = await desktop?.project?.('refresh').catch(() => undefined)
      if (!live || changing.current || !result?.summaries) return
      const rows = new Map(result.summaries.map(row => [row.id, row]))
      s.setLibrary(prev => ({ ...prev, projects: prev.projects.map(p => rows.get(p.id) ?? p) }))
    }
    if (!library.projectFiles?.standby) void refresh()
    window.addEventListener('focus', refresh)
    return () => {
      live = false
      window.removeEventListener('focus', refresh)
    }
  }, [home, separate, library.active])
  useEffect(() => {
    if (!desktop) return
    return desktop.onClose(async () => {
      if (changing.current) return desktop!.finishClose(false)
      if (
        (s.importing ||
          s.backgroundImport ||
          modal === 'export' ||
          exportTask?.kind === 'running' ||
          modal === 'analyzing' ||
          looksJob.pending ||
          modal === 'match' ||
          modal === 'generation' ||
          modal === 'healing' ||
          modal === 'harmonize' ||
          draft) &&
        !confirm(tr('仍有未完成的操作，关闭后将停止。确认退出？'))
      ) {
        desktop!.finishClose(false)
        return
      }
      try {
        await flush()
        desktop!.finishClose(true)
      } catch {
        desktop!.finishClose(confirm(tr('本次项目改动未保存成功。仍要退出吗？')))
      }
    })
  }, [s.importing, !!s.backgroundImport, modal, draft, exportTask?.kind, !!looksJob.pending, library])
  function close() {
    if (modal === 'healing') setHealing(undefined)
    setSettingsPage(undefined)
    show(null)
  }
  function openRepair(mode: HealingMode) {
    if (!current || !processed || notice) return say(tr(notice) || tr('请等照片加载完成'))
    setTool('hand')
    setOverlay(false)
    const image = healingInput()
    if (!image) return
    setHealing({ image, mode })
    show('healing')
  }
  function openFlow(mode: FlowMode, options: Omit<FlowEntry, 'mode'> = {}) {
    if (!desktop) return
    if (s.backgroundImport) return say(tr('请先完成或停止导入'))
    if (mode !== 'draw' && current && (!processed || notice)) return say(tr(notice) || tr('请等照片加载完成'))
    setTool('hand')
    looksJob.cancel()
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
    setGallery(false)
    close()
  }
  function switchGallery(open: boolean) {
    if (quickLooks && layout.presets === 'auto') closeLooks()
    else looksJob.cancel()
    setGallery(open)
    setTool('hand')
    setZen(false)
  }
  const exportId = separate && exportTask && exportTask.kind !== 'done' ? exportTask.projectId : undefined
  useEffect(() => {
    if (!separate || !desktop?.exportOwner) return
    s.trackExport(exportId, exportTask?.photoIds)
    void desktop.exportOwner(exportId, exportTask?.photoIds).catch(() => say(tr('项目操作失败，请检查保存状态')))
  }, [exportId, separate])
  function canSwitch() {
    if (!s.backgroundImport && !s.importing && (separate || !exportTask || exportTask.kind === 'done')) return true
    say(tr('请先完成当前项目的导入或导出'))
    return false
  }
  async function fileAction(action: string, id?: string, value?: string | boolean) {
    if (!desktop?.project || changing.current || creation || !canSwitch()) return
    changing.current = true
    try {
      if (action === 'migrate' || action === 'release') setArchiving(true)
      // Allow recovery from an unwritable initial directory.
      if (action !== 'directory') await flush()
      const photos = action === 'example' ? await samples() : undefined
      const response = await desktop.project(action, { id, value, photos, presetRevision: knownPresets() })
      if (response?.snapshot) {
        s.replaceLibrary(restoreLibrary(response.snapshot))
        if (action !== 'migrate') enterProject()
        return true
      }
      if (response?.backedUp) say(tr('项目已备份'))
      if (response?.info) s.setLibrary(prev => {
        const rows = response.summaries
        return {
          ...prev, projectFiles: response.info,
          projects: !rows ? prev.projects : prev.projects.flatMap(p =>
            p.id === prev.active ? [p] : rows.filter(row => row.id === p.id)),
        }
      })
    } catch {
      say(tr('项目操作失败，请检查保存状态'))
    } finally {
      setArchiving(false)
      changing.current = false
    }
  }
  async function createFile(photos: Photo[] = []) {
    if (!desktop?.project || changing.current || creation) return
    await flush()
    const result = await desktop.project('suggest', { id: photos[0]?.id, name: tr('新项目') })
    if (!result?.draft) return
    return new Promise<Library | undefined>(finish => setCreation({ ...result.draft!, photos, finish }))
  }
  async function newEmpty() {
    if (!canSwitch()) return
    if (!separate && !await fileAction('migrate')) return
    try {
      const snapshot = await createFile()
      if (snapshot) {
        s.replaceLibrary(snapshot)
        enterProject()
      }
    } catch { say(tr('项目操作失败，请检查保存状态')) }
  }
  function enterProject() {
    setHome(false)
    setRef('')
    setMode('single')
    switchGallery(false)
    setPanel('调色')
    close()
  }
  function openProject(id: string) {
    if (library.projectFiles?.standby) {
      const row = library.projects.find(p => p.id === id)
      if (row) void fileAction(row.summary?.legacy ? 'legacy' : 'switch', id)
      return
    }
    if (separate && id !== project.id) return void fileAction('switch', id)
    setHome(false)
    if (id !== project.id || home) {
      setRef('')
      setMode('single')
      if (id !== project.id) s.activate(id)
      switchGallery(false)
      setPanel('调色')
    }
    close()
  }
  async function importFiles(files: (Source | File)[], newProject: boolean) {
    const independent = newProject && !!desktop?.project
    if (independent && (!files.length || !canSwitch() || (!separate && !await fileAction('migrate')))) {
      discardSources(files)
      return
    }
    await s.add(files, newProject, () => {
      if (!newProject) return
      setHome(false)
      setMode('single')
      setRef('')
      switchGallery(false)
      setPanel('调色')
    }, independent ? createFile : undefined)
  }
  async function openPhotos(folder = false, newProject = false) {
    if (s.backgroundImport) return say(tr('请先完成或停止导入'))
    if (!desktop) {
      file.current?.click()
      return
    }
    try {
      const files = await desktop.pickSources(folder === true)
      await importFiles(files, newProject)
    } catch {
      say(tr('无法读取所选文件或文件夹'))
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
    let adopted = false
    const copies: Photo[] = []
    if (sources.length > 1) show('analyzing')
    try {
      for (const source of sources) {
        if (cancelBatch.current) return
        if (sources.length > 1) setProgress(tr('创建虚拟副本') + ' ' + (copies.length + 1) + ' / ' + sources.length)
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
      adopted = s.addCopies(
        sources.map((p) => p.id),
        copies,
      )
      if (!adopted) return say(tr('项目或原照片已改变，未创建副本，请重新选择'))
      say(
        copies.length === 1 ? tr('已创建独立编辑的虚拟副本') : tr('已创建 {0} 张副本，可整批撤销', copies.length),
      )
    } catch {
      say(tr('无法创建副本，请检查原片'))
    } finally {
      if (!adopted) discardSources(copies)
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
    looksJob.cancel()
    if (comparison) setMode('single')
    setComparison(null)
    place(null)
    if (s.jump(position)) revealFilm({ all: false })
  }
  function setEdit(e: Edit, title: string) {
    if (error) return say(tr('原片缺失'))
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
  function showLooks() {
    if (gallery) switchGallery(false)
    setZen(false)
    ws.dock('presets', layout.presets)
    setTool('hand')
    setOverlay(false)
  }
  function toggleLooks() {
    if (quickLooks) closeLooks()
    else showLooks()
  }
  function revealPanel(next: Panel) {
    if (next === '预设') return showLooks()
    if (gallery) switchGallery(false)
    ws.expandPanel()
    // A shared slot or a narrow workspace can only show one panel. Revealing
    // the controls here is navigation, so keep the canvas job running.
    if (layout.showPresets && !pinned && !ws.external) ws.toggleShelf(false)
    if (next === '图层') setTool('hand')
    setPanel(next)
  }
  function toolAction(action: ToolboxAction) {
    switch (action) {
      case 'import':
        return void openPhotos()
      case 'guides':
        return (tool === 'crop' ? setCropGuides : setGuides)((v) => !v)
      case 'hand':
        return setTool('hand')
      case 'crop':
      case 'heal':
      case 'liquify':
        return selectTool(action)
      case 'patch':
      case 'clone':
      case 'remove':
        return void openRepair(action)
      case 'fill':
        return openFlow('fill')
      case 'rotate':
      case 'flip': {
        setTool('hand')
        const turn = action === 'rotate'
        return setEdit(transform(current, turn), turn ? '顺时针旋转' : '水平翻转')
      }
      case 'reset':
        setTool('hand')
        return setEdit(blank(), '重置效果')
      case 'presets':
        return toggleLooks()
      case 'zen':
        return setZen(true)
    }
  }
  function step(delta: number) {
    const visible = visibleIds.current
    if (!visible.length) return
    const index = visible.indexOf(current.id)
    s.focus(visible[index === -1 ? 0 : (index + delta + visible.length) % visible.length])
  }
  useEffect(() => {
    function down(e: KeyboardEvent) {
      if (ws.menu || ws.interacting()) return
      const layoutKey =
        e.target instanceof Element &&
        e.target.closest(
          '.ws-grip, .ws-divider, .ws-dock-bar, .ws-shelf-bar, .ws-layout-button, .tb-toggle, .fs-fold, .fs-actions, .fs-heart, .fs-favorite, .fs-modes, .fs-dock-heading',
        )
      if (layoutKey && e.key === ' ' && e.target instanceof HTMLButtonElement) return
      // Only let the focused inspector controls navigate with Tab. The
      // canvas and mouse-driven workspace keep the original focus shortcut.
      if (e.key === 'Tab' && e.target instanceof Element) {
        if (e.target.matches('[aria-disabled=true][aria-description]')) return
        if ((layoutKey || e.target.closest('.portrait, .portrait-models')) && e.target.matches(':focus-visible'))
          return
      }
      if (e.isComposing || e.defaultPrevented || document.querySelector('.lb-dialog[open], .lb-popover'))
        return
      if (e.key === 'Escape' && looksJob.pending) {
        looksJob.cancel()
        e.preventDefault()
        return
      }
      if (
        e.key === 'Escape' &&
        quickLooks &&
        !zen &&
        !modal &&
        !home &&
        !s.importing &&
        tool === 'hand' &&
        !brush &&
        placing === null &&
        !comparison
      ) {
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
          if (n === 3 && current) showLooks()
          else {
            if (n === 2 && quickLooks) closeLooks()
            switchGallery(n === 1)
          }
        }
        return
      }
      if (home) {
        if (k === 'escape') setHome(false)
        return
      }
      if (
        ctrl &&
        current &&
        docked &&
        ((!e.shiftKey && (k === 'b' || k === 'j')) || (e.shiftKey && k === 'l'))
      ) {
        e.preventDefault()
        if (e.repeat) return
        if (k === 'b') ws.togglePanel()
        else if (k === 'j') ws.toggleFilm()
        else if (ws.trigger.current) ws.show('layout', ws.trigger.current)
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
        else say(tr('当前没有导出任务 · Shift + E 打开导出设置'))
        return
      }
      if (desktop && ctrl && k === 'n' && !e.shiftKey) {
        e.preventDefault()
        openProjects()
        return
      }
      if (!current) return
      if (error && ((k === 'e' && (ctrl || e.shiftKey) && !exportTask) ||
          (ctrl && (k === 'v' || (k === 's' && e.shiftKey))) || (!ctrl && ['c', 'j', 'h'].includes(k)))) {
        e.preventDefault()
        say(tr('原片缺失'))
        return
      }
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
        else if (desktop && k === 'g') switchGallery(true)
        else if (desktop && k === 't') {
          switchGallery(false)
          view('single')
        } else if (desktop && !gallery && ['+', '=', '-', '0', '1'].includes(k)) {
          zoomCommand.current?.(k === '0' ? 'fit' : k === '1' ? 'actual' : k === '-' ? 'out' : 'in')
        } else if (k === "'") copyPhoto(current.id)
        else if (k === 'z' || k === 'y') jump(history.position + (k === 'y' || e.shiftKey ? 1 : -1))
        else if (desktop && k === 'c' && selected.length === 1 && !e.shiftKey) {
          if (window.getSelection()?.toString()) return
          copySource.current = current
          say(tr('已复制修图效果 · 在其他照片上按 Ctrl + V 选择粘贴内容'))
        } else if (k === 'v' && (desktop || presetPasteEnabled)) {
          // The native paste event, unlike keydown, carries the user's text.
          // Do not open the effects dialog before the preset panel can inspect it.
          if (e.repeat || looksJob.pending) return e.preventDefault()
          if (presetPasteEnabled) return
          if (!pasteEffects()) say(tr('请先在一张样片上按 Ctrl + C 复制效果'))
        } else if (k === 'c' || (k === 's' && e.shiftKey)) show('sync')
        else if (k === 'e') show('export')
        else return
      } else if (desktop && e.shiftKey && k === 'e') show('export')
      else if (e.shiftKey && k === 's') {
        if (!e.repeat) toggleLooks()
      } else if (desktop && gallery && k === 'd') switchGallery(false)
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
      } else if (k === 'p') s.mark(current.id, { favorite: !kept(current) })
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
    // Inputs in the native inspector belong to another DOM realm. Let
    // their native edit keys work, routing only workspace commands here.
    const popup = ws.external
    function inspectorKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null
      const field = target?.closest?.(
        'textarea, select, input:not([type=range]):not([type=checkbox]):not([type=radio]), [contenteditable=true]',
      )
      if (field || e.defaultPrevented || document.querySelector('dialog:modal') || e.key === 'Tab') return
      if (
        (e.ctrlKey || e.metaKey) &&
        ['z', 'y', 's', 'b', 'j', 'l', 'e', 'f', 'g', 't'].includes(e.key.toLowerCase())
      )
        down(e)
      else if (e.key === 'Escape') down(e)
    }
    popup?.addEventListener('keydown', inspectorKey)
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    return () => {
      popup?.removeEventListener('keydown', inspectorKey)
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
  // Size the initial RGB16 grid from this pane, never the previous photo's
  // zoom. Once mounted the viewer supplies its own exact crop and scale.
  useLayoutEffect(() => {
    const area = stage.current
    if (canEdit || !current || !area) return
    const { width, height } = sizeOf(current)
    const scale = devicePixelRatio * Math.min(area.clientWidth / width, area.clientHeight / height)
    displayEdge.current = displayDemand(width * scale, height * scale, current.edit.crop?.w, current.edit.crop?.h)
  }, [current?.id, canEdit, gallery, home])
  const committed = current && preview === current.edit && !draft && !overlay && !comparing &&
    !looksJob.pending && !notice && !precisionPending ? processed : undefined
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
  const autoGuard = useAutoGuard(maskProps, say)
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
        say(error instanceof Error ? tr(error.message) : tr('请重新取样'))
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
    placing === null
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
  const looks = original && (presetStatus === 'unavailable'
    ? <div className="muted-note">{tr('个人预设暂不可用，项目可正常保存')}</div>
    : <Looks
      frames={committed && before ? { before, after: committed } : undefined}
      onDismiss={quickLooks ? closeLooks : undefined}
      onOtherPaste={presetPasteEnabled ? pasteEffects : undefined}
      photo={current}
      activeKey={looksJob.activeKey}
      activeStrength={looksJob.activeStrength}
      onClearLook={applyToSelection ? looksJob.clearSelection(batch) : looksJob.onClearLook}
      presets={library.presets}
      openModels={openModels}
      onReplace={(presets) => s.setLibrary((prev) => ({ ...prev, presets }))}
      onApplySelected={(p, key, strength) => void looksJob.run(batch, true, p, key, strength)}
      onAdd={(preset) => s.setLibrary((prev) => ({ ...prev, presets: [preset, ...prev.presets] }))}
      save={() => show('save')}
      batchMode={applyToSelection}
      onSelectAll={() => s.all(visibleIds.current)}
      onSingle={() => s.all([])}
      count={presetScopeEmpty ? 0 : selected.length}
      apply={(p, key, strength) => void looksJob.run([current], false, p, key, strength)}
    />
  )
  const timeline = panel === '历史' && (
    <>
      <div className="panel-title">{tr('历史记录')}</div>
      <div className="log">
        {['打开项目', ...history.actions.map((a) => a.title)]
          .map((title, i) => (
            <button
              key={i}
              onClick={() => jump(i)}
              className={history.position === i ? 'active' : i > history.position ? 'future' : ''}
            >
              <span>{String(i).padStart(2, '0')}</span>
              {toolHistory(title)}
              {history.position === i && <Check size={15} />}
            </button>
          ))
          .reverse()}
      </div>
    </>
  )
  const rail = (
    <>
      <div className="inspector" key={panel} inert={error}>
        {panel === '图层' ? (
          <LayerPanel
            key={current?.id}
            layers={edit.layers ?? []}
            activeId={activeLayer}
            onSelect={selectLayer}
            onPreview={(layers) => setDraft({ ...current.edit, layers })}
            onChange={(layers, title) => setEdit({ ...current.edit, layers }, title)}
          />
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
          timeline
        ) : desktop && maskProps && panel === '调色' && processed ? (
          <>
            <DevelopPanel
              key={current.id}
              onMatchColor={photos.length > 1 ? () => show('harmonize') : undefined}
              {...maskProps}
              onCrop={() => setTool('crop')}
              revealTerm={revealTerm && !/lut|滤镜|cube/i.test(revealTerm) ? revealTerm : undefined}
              onRevealTerm={() => setRevealTerm(undefined)}
              photo={current}
              processed={fitHistogram ?? processed}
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
              reveal={!!revealTerm && /lut|滤镜|cube/i.test(revealTerm)}
              onReveal={() => setRevealTerm(undefined)}
              value={edit.lut}
              onChange={(lut, commit) =>
                maskProps.onChange({ ...current.edit, lut }, commit ? '滤镜 · LUT' : undefined)
              }
            />
          </>
        ) : desktop && maskProps && panel === '光影' ? (
          <>
            <nav className="scene-tabs" aria-label={tr('光影工具')}>
              <button aria-pressed={lightTab === 'lighting'} onClick={() => setLightTab('lighting')}>
                <SunMedium size={15} />
                {tr('光影重塑')}
              </button>
              <button aria-pressed={lightTab === 'lens'} onClick={() => setLightTab('lens')}>
                <Aperture size={15} />
                {tr('镜头虚化')}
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
              auto={autoGuard}
              liquify={tool === 'liquify'}
              reveal={showGuard}
              onRevealed={() => requestGuard(false)}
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
              onChange={autoGuard.apply}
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
            preview={processed && (draft || precisionPending) ? undefined : fitHistogram ?? processed}
            crop={fitHistogram ? null : preview.crop}
            onChange={(curves, commit) => {
              const e = { ...current.edit, curves, manualCurves: !!curves }
              if (commit) setEdit(e, '曲线')
              else setDraft(e)
            }}
          />
        ) : panel === '背景' && desktop && maskProps ? (
          <BackgroundPanel key={current.id} {...maskProps} onGenerate={() => openFlow('background')} />
        ) : panel === '局部' ? (
          <>
            {desktop && maskProps && <SemanticPanel key={current.id} {...maskProps} />}
            <LocalPanel
              base={current.edit.local}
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
            processed={fitHistogram ?? processed}
            onChange={(e, done) => (done ? setEdit(e, 'HSL 混色') : setDraft(e))}
          />
        ) : (
          canEdit && (
            <>
              <Adjust
                original={original}
                processed={fitHistogram ?? processed}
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
      <div className="sync-bar" inert={error}>
        {presetStatus !== 'unavailable' && !(quickLooks && looks) && (
          <button onClick={() => show('save')}>
            <BookImage size={15} />
            {tr('保存预设')}
          </button>
        )}
        <button onClick={() => show('sync')} title={shortcut('Ctrl + Shift + S')}>
          <CopyCheck size={15} />
          {layersOpen && edit.layers?.length ? tr('同步图层') : tr('批量同步设置')}
        </button>
      </div>
      <PanelRail
        panels={panels}
        desktop={!!desktop}
        photo={current}
        edit={edit}
        active={quickLooks && !grid.dual ? '预设' : panel}
        side={grid.panelEdge}
        collapsed={grid.panelCollapsed}
        order={layout.order}
        onOrder={(order) => ws.set({ order })}
        onSelect={revealPanel}
      />
    </>
  )
  const Brand = desktop ? 'div' : 'button'
  return (
    <div
      className={'studio' + (desktop ? ' windows' : '') + (zen ? ' zen' : '')}
      onDragOver={(e) => {
        e.preventDefault()
        if (!modal && !creation && !changing.current && !s.importing && !s.backgroundImport && e.dataTransfer.types.includes('Files')) setDragging(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        if (!modal && !creation && !changing.current && !s.importing && !s.backgroundImport) {
          const files = Array.from(e.dataTransfer.files)
          if (desktop)
            desktop
              .dropped(files)
              .then((sources) => 'projectKey' in sources ? setIncomingProject(sources.projectKey) : importFiles(sources, home))
              .catch(() => say(tr('无法导入拖放的文件')))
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
      {!library.projectFiles?.standby && <header className="topbar">
        <div className="head-left">
          <Brand
            className="brand"
            title={desktop ? undefined : tr('本地项目')}
            onClick={desktop ? undefined : openProjects}
          >
            <svg viewBox="0 0 32 28" width="29" height="26" aria-hidden="true">
              <path fill="currentColor" d="M1 24 13 4h8L9 24zm12 0L25 4h7L20 24z" />
            </svg>
            <strong>ImageStride</strong>
          </Brand>
          <i />
          {desktop && (
            <button className="home-button" title={tr('返回主页')} aria-label={tr('返回主页')} onClick={() => setHome(true)}>
              <Home size={17} />
            </button>
          )}
          <button className="project" onClick={openProjects}>
            <span>{projectTitle(project)}</span>
            <ChevronDown size={14} />
          </button>
          <button
            className="search-button"
            aria-label={tr('搜索照片和功能')}
            title={tr('搜索照片和功能 Ctrl + F')}
            onClick={() => show('search')}
          >
            <Search size={16} />
          </button>
        </div>
        <div className="head-right">
          <span className="local" title={tr('照片与处理数据均留在当前设备')}>
            {saved === 'saved' ? <CircleCheck size={14} /> : <HardDrive size={14} />}
            {tr(pageTitle)}
          </span>
          <i />
          {current && !gallery && <LayoutButton ws={ws} />}
          <button
            className="is-settings"
            onClick={() => openSettings()}
            aria-label={tr('设置')}
            aria-haspopup="dialog"
            title={tr('设置')}
            aria-description={prefs.state?.version ? tr('发现新版本') : undefined}
          >
            <Settings2 size={18} />
            {prefs.state?.version && <span className="is-update-badge" aria-hidden="true" />}
          </button>
          <button title={tr('帮助')} onClick={() => show('help')} aria-label={tr('帮助')}>
            <CircleHelp size={17} />
          </button>
          <i />
          <button
            onClick={() => jump(history.position - 1)}
            title={tr('撤销 Ctrl + Z')}
            aria-label={tr('撤销')}
            disabled={!undo}
          >
            <Undo2 size={18} />
          </button>
          <button
            onClick={() => jump(history.position + 1)}
            title={tr('重做 Ctrl + Y')}
            aria-label={tr('重做')}
            disabled={!redo}
          >
            <Redo2 size={18} />
          </button>
          <ExportAction count={error ? 0 : selected.length} task={exportTask} onClick={() => show('export')} />
        </div>
      </header>}
      {library.projectFiles?.standby ? null : !current ? (
        <div className="empty">
          <Images size={50} />
          <h2>{projectTitle(project)}</h2>
          <span>{tr('将本地照片拖到此处，或选择文件开始精修')}</span>
          <button className="primary" onClick={() => openPhotos()}>
            <ImagePlus size={17} />
            {tr('导入照片')}
          </button>
          {desktop && (
            <button onClick={() => openPhotos(true)}>
              <FolderOpen size={16} />
              {tr('导入文件夹')}
            </button>
          )}
          {desktop && (
            <button className="is-intensive" onClick={() => openFlow('draw')}>
              <Workflow size={16} />
              {tr('文字生成图片')}
            </button>
          )}
        </div>
      ) : (
        <main
          ref={ws.container}
          className={'work' + (gallery ? ' gallery' : docked ? ' ws-grid' : '')}
          style={docked ? grid.grid : undefined}
          data-film={docked ? layout.film : undefined}
          data-film-collapsed={layout.filmCollapsed}
          data-looks={quickLooks ? (grid.dual ? 'dual' : 'slot') : undefined}
          data-dragging={ws.drop?.part}
          data-resizing={!!ws.preview}
        >
          {!gallery && (
            <>
              {!layout.hideTools && (
                <Toolbox
                  offline={error}
                  side={layout.tools}
                  labels={layout.toolNames}
                  desktop={!!desktop}
                  tool={tool}
                  guides={tool === 'crop' ? cropGuides : guides}
                  quickLooks={quickLooks}
                  onAction={toolAction}
                  onLabels={(toolNames) => ws.set({ toolNames })}
                  grip={<Grip ws={ws} part="tools" vertical={layout.tools === 'top'} />}
                />
              )}
              <div
                ref={stage}
                className={
                  'stage' +
                  (edit.background?.mode === 'transparent' ? ' show-alpha' : '')
                }
              >
                {canEdit ? (
                  <Viewer
                    precisionPending={precisionPending}
                    precisionStatus={precisionStatus}
                    precisionWarning={precisionWarning}
                    portraitDraft={panel === '人像' && !grading ? draft ?? undefined : undefined}
                    onNativeWindow={setWindowId}
                    gradeDraft={grading && draft ? draft : undefined}
                    photo={
                      (!precisionPending || grading) &&
                      (grading || (!draft && preview === current.edit) || (draft && panel === '人像')) &&
                      !overlay &&
                      !comparing &&
                      !looksJob.pending &&
                      !notice &&
                      (!modal || modal === 'export') &&
                      !home &&
                      !s.importing &&
                      exportTask?.kind !== 'running'
                        ? inspectionPhoto
                        : undefined
                    }
                    faceBoxes={faceBoxes.layer?.source === original ? faceBoxes.layer : undefined}
                    zoomCommand={zoomCommand}
                    displayEdge={displayEdge}
                    fitColorReady={!draft && fitColorReady}
                    onFitFrame={setFitFrame}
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
                      layersOpen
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
                    revision={reload}
                    renderSettings={renderSettings}
                    backgroundBusy={!!ws.preview || dragging || autoGuard.pending || panelBusy || busy.current}
                    mode={mode}
                    tool={tool}
                    showOriginal={peek}
                    onCrop={(crop) => {
                      setEdit({ ...edit, crop }, '裁剪')
                      setTool('hand')
                    }}
                    onCancel={() => setTool('hand')}
                    onPaint={brush ? paintMask : undefined}
                    onWarp={(path, done) => {
                      const e = { ...current.edit, warps: [...current.edit.warps, ...path] }
                      autoGuard.apply(e, done ? '手动液化' : undefined)
                    }}
                    onHeal={(x, y, r) => {
                      const point = { x, y, r: Math.max(r, 2 / sizeOf(current, false).width) }
                      const next = prepareSpot?.(point) ?? { ...edit, spots: [...edit.spots, planSpot(processed, point, edit.spots)] }
                      setEdit(next, '污点修复')
                    }}
                    onPickReference={() => show('reference')}
                  />
                ) : !error && current.thumb ? (
                  <div className="raw-placeholder" aria-busy="true">
                    <img
                      key={JSON.stringify([project.id, current.id, reload])}
                      src={current.thumb}
                      alt={tr('原片缩略图')}
                      data-turned={!!(current.edit.rotation % 2)}
                      style={{ transform: `scaleX(${current.edit.mirror ? -1 : 1}) rotate(${current.edit.rotation * 90}deg)` }}
                    />
                  </div>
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
                {!looksJob.pending && notice && !error && (
                  <div className="stage-progress" role="status">
                    {notice.startsWith('正在') && <LoaderCircle size={14} />}
                    {tr(notice)}
                    {retryNoise && <button onClick={retryNoise}>{tr('重试')}</button>}
                  </div>
                )}
                {looksJob.pending && (
                  <div className="stage-progress look-progress" data-look-pending="" role="status">
                    <LoaderCircle size={14} />
                    <span>
                      {looksJob.pending.name} · {tr(looksJob.pending.label)}
                    </span>
                    <button onClick={looksJob.cancel} aria-label={tr('取消应用预设')}>
                      {tr('取消')}
                    </button>
                  </div>
                )}
                {zen && (
                  <button className="exit-zen" title={tr('退出专注 Tab')} onClick={() => setZen(false)}>
                    <Minimize size={17} />
                    {tr('退出专注')}
                  </button>
                )}
              </div>
              <PanelDock
                ws={ws}
                active={panel}
                shelf={quickLooks ? looks : undefined}
                blocked={!!modal || !!s.importing || !!ws.menu}
              >
                <DevelopFolds projectId={project.id}>{rail}</DevelopFolds>
              </PanelDock>
              {docked && ws.drop && <DropPreview ws={ws} />}
            </>
          )}
          <div className="film">
            <Filmstrip
              onGallery={() => switchGallery(!gallery)}
              onPresetScopeEmpty={quickLooks ? setPresetScopeEmpty : undefined}
              reveal={filmReveal}
              side={layout.film}
              collapsed={layout.filmCollapsed}
              onToggleCollapsed={ws.toggleFilm}
              grip={<Grip ws={ws} part="film" vertical={!isSide(layout.film)} />}
              projectId={project.id}
              sourceRevision={reload}
              shortcuts={filmKeys}
              onCommitMarks={(ids, patch, title) => {
                const chosen = new Set(ids)
                return s.commit(title, (p) => (chosen.has(p.id) ? applyMark(p, patch) : p))
              }}
              key={project.id}
              visibleIds={visibleIds}
              photos={photos}
              current={current}
              selected={selected}
              onSelect={s.select}
              onOpen={(id) => {
                s.focus(id)
                switchGallery(false)
              }}
              onImport={gallery || layout.hideTools ? () => openPhotos() : undefined}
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
                  say(tr('这些照片仍在导出任务中，请先完成或结束任务'))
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
            {docked && !layout.filmCollapsed && (
              <Divider ws={ws} part="film" axis={isSide(layout.film) ? 'width' : 'height'} />
            )}
          </div>
        </main>
      )}
      {ws.menu && <LayoutMenu ws={ws} desktop={!!desktop} />}
      {dragging && (
        <div className="blocker">
          <ImagePlus />
          {home ? tr('松开以新建本地项目') : tr('松开以添加到「{0}」', projectTitle(project))}
        </div>
      )}
      {creation && (
        <NewProject
          name={creation.name}
          directory={creation.directory}
          cancel={() => { creation.finish(); setCreation(undefined) }}
          browse={async () => (await desktop?.project?.('browse'))?.directory}
          create={async name => {
            const result = await desktop?.project?.('create', { name, photos: creation.photos, presetRevision: knownPresets() })
            if (!result?.snapshot) return false
            creation.finish(restoreLibrary(result.snapshot))
            setCreation(undefined)
            return true
          }}
        />
      )}
      {home && (
        <ProjectHome
          fileAction={desktop?.project ? fileAction : undefined}
          library={library}
          open={openProject}
          onImport={(folder) => void openPhotos(folder, true)}
          create={(name) => {
            if (desktop?.project) return void newEmpty()
            s.create(name)
            setHome(false)
            switchGallery(false)
            setMode('single')
            setPanel('调色')
          }}
          rename={(id, name) => separate && id !== project.id ? void fileAction('rename', id, name) :
            s.setLibrary((prev) => ({
              ...prev,
              projects: prev.projects.map((p) => (p.id === id ? { ...p, name } : p)),
            }))
          }
          trash={(id, trashed) => {
            if (trashed && exportTask?.projectId === id && exportTask.kind !== 'done') {
              window.alert(tr('此项目仍有导出任务，请先完成或结束任务'))
              return
            }
            if (separate) return void fileAction('trash', id, trashed)
            s.setLibrary((prev) => ({
              ...prev,
              projects: prev.projects.map((p) => (p.id === id ? { ...p, trashed } : p)),
            }))
          }}
          onHelp={() => show('help')}
          onSettings={() => openSettings()}
        />
      )}
      {s.backgroundImport && !modal && !s.importing && (
        <div className="raw-import-progress">
          <LoaderCircle size={15} />
          <span role="status">{tr(s.backgroundImport)}</span>
          <button onClick={s.stopImport}>{tr('停止后续导入')}</button>
        </div>
      )}
      {(modal === 'analyzing' || !!s.importing || archiving) && (
        <dialog
          className="blocker"
          ref={blocker}
          aria-label={tr('正在本机处理')}
          onCancel={(e) => {
            e.preventDefault()
            if (modal === 'analyzing') cancelProcessing()
          }}
        >
          <LoaderCircle />
          <span aria-live="polite">{archiving ? tr('正在本机处理') : tr(s.importing) || tr(progress)}</span>
          {modal === 'analyzing' && (
            <button className="primary" onClick={cancelProcessing} disabled={cancelBatch.current}>
              {tr('取消')}
            </button>
          )}
        </dialog>
      )}
      {s.notice && !modal && (
        <div role="status" className="notice">
          {tr(s.notice)}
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
                    {p.summary?.cover ? <Thumbnail thumb={p.summary.cover} edit={null} gallery={false} /> : cover ? (
                      <Thumbnail thumb={cover.thumb} edit={cover.edit} gallery={false} />
                    ) : (
                      <FolderOpen />
                    )}
                    <span>{projectTitle(p)}</span>
                    <small>{tr('{0} 张', p.summary?.count ?? p.photos.length)}</small>
                    {project.id === p.id && <Check size={15} />}
                  </button>
                )
              })}
          </div>
          {desktop?.project && !rename ? (
            <div className="name-form">
              <button className="primary" onClick={() => { close(); void newEmpty() }}>
                <Plus size={16} />{tr('新建项目')}
              </button>
            </div>
          ) : <form
            className="name-form"
            onSubmit={(e) => {
              e.preventDefault()
              if (!projectName.trim()) return
              if (rename) s.update({ name: projectName.trim() })
              else {
                s.create(projectName.trim())
                setRef('')
                setMode('single')
                switchGallery(false)
                setPanel('调色')
              }
              close()
            }}
          >
            <input
              type="text"
              maxLength={36}
              data-initial-focus
              placeholder={rename ? tr('新的名称') : tr('新项目名称')}
              value={projectName}
              onChange={(e) => setName(e.target.value)}
            />
            <button className="primary" disabled={!projectName.trim()}>
              {!rename && <Plus size={16} />}
              {rename ? tr('确认重命名') : tr('新建项目')}
            </button>
          </form>}
          <button
            className="rename"
            onClick={() => {
              setName(rename ? '' : project.name)
              setRename(!rename)
            }}
          >
            <Pencil size={13} />
            {rename ? tr('取消重命名') : tr('重命名当前项目')}
          </button>
        </Popup>
      )}
      {modal === 'reference' && (
        <Popup title="选择参考图" close={close}>
          <div className="references">
            {photos.map((p) => (
              <button onClick={() => pickReference(p.id)} key={p.id}>
                <img src={p.thumb} alt="" loading="lazy" />
                <span>{p.name}</span>
              </button>
            ))}
          </div>
        </Popup>
      )}
      {modal === 'help' && (
        <Popup title="帮助" close={close}>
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
            s.commit('收藏挑选结果', (p) => (picks.has(p.id) ? setFavorite(p, true) : p))
            s.all(ids)
            revealFilm({ all: true })
            close()
            switchGallery(true)
            say(tr('已收藏 {0} 张照片', ids.length))
          }}
        />
      )}
      {modal === 'search' && (
        <Popup title="搜索照片和功能" close={close}>
          <SearchTools
            shortcuts={
              desktop
                ? {
                    help: () => show('help'),
                    settings: () => openSettings(),
                    recommended: () => openSettings('常用模型'),
                    performance: () => openSettings('性能'),
                    device: () => show('device'),
                    models: () => openModels([], 'generation'),
                    objectPicker: () => openModels(['sam-encoder', 'sam-decoder']),
                    draw: () => openFlow('draw'),
                    ...(current && !error
                      ? {
                          export: () => show('export'),
                          gallery: () => {
                            switchGallery(true)
                            close()
                          },
                          exposure: () => {
                            if (!original) return say(tr('请等照片加载完成'))
                            const next = patchValues(
                              current.edit,
                              exposureRepair(read(resize(original, 300)).data),
                            )
                            setEdit({ ...next, softExposure: true }, '曝光修复')
                            setRevealTerm('曝光')
                            revealPanel('调色')
                            close()
                          },
                          ...(docked && {
                            layout: () => {
                              close()
                              if (ws.trigger.current) ws.show('layout', ws.trigger.current)
                            },
                          }),
                          liquify: () => {
                            revealPanel('人像')
                            setTool('liquify')
                            close()
                          },
                          guard: () => {
                            revealPanel('人像')
                            requestGuard(true)
                            close()
                          },
                          sync: () => show('sync'),
                          crop: () => {
                            switchGallery(false)
                            setTool('crop')
                            close()
                          },
                          edit: () => openFlow('edit'),
                          insert: () => openFlow('insert'),
                          fill: () => openFlow('fill'),
                          ...generationActions(({ mode, ...options }) => openFlow(mode, options)),
                          extend: () => openFlow('extend'),
                          background: () => openFlow('background'),
                          patch: () => openRepair('patch'),
                          clone: () => openRepair('clone'),
                          remove: () => openRepair('remove'),
                          harmonize: photos.length > 1 ? () => show('harmonize') : undefined,
                        }
                      : {}),
                  }
                : undefined
            }
            photos={photos}
            onFocus={(id) => {
              s.focus(id)
              switchGallery(false)
              close()
            }}
            onAlgorithms={(feature) => openModels([], feature)}
            onPanel={(p, term) => {
              if (p === '调色' && desktop) setRevealTerm(term || undefined)
              if (p === '光影') setLightTab(/镜头|虚化|景深|光斑|lens|blur|depth of field|bokeh/i.test(term) ? 'lens' : 'lighting')
              if (p === '人像' && /匹配|同一人|跨照|match|same person|cross.photo/i.test(term) && current) {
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
            say(tr('已统一 {0} 张照片，可整批撤销', count))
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
            if (gallery) switchGallery(false)
            revealPanel('图层')
            setMode('single')
            close()
          }}
          gpu={accelerated}
          onClose={close}
          onAdd={async (source) => {
            close()
            setHome(false)
            setMode('single')
            switchGallery(false)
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
          back={backToSettings}
        />
      )}
      {modal === 'settings' && settingsPage && (
        <Popup title="设置" close={close} locked={prefs.locked}>
          <Settings
            projectDirectory={library.projectFiles?.directory}
            changeProjectDirectory={() => void fileAction('directory')}
            prefs={prefs}
            unsaved={saved === 'memory'}
            blocked={!!(
              s.importing || s.backgroundImport || tool === 'crop' || draft || finishPreview ||
              autoGuard.pending || busy.current || panelBusy || looksJob.pending ||
              notice.startsWith('正在') || (exportTask && exportTask.kind !== 'done')
            )}
            page={settingsPage}
            dismiss={close}
            onPage={setSettingsPage}
            openModels={openModels}
            openDevice={() => show('device')}
            accelerated={hardware}
            renderer={device.renderer || device.reason}
          />
        </Popup>
      )}
      {modal === 'device' && (
        <Popup title="硬件加速" close={close} back={backToSettings}>
          <button className="device-settings-link" onClick={() => openSettings('性能')}>
            {tr('生成模型性能设置')}
          </button>
          <div className="device-info">
            <b>{precisionStatus ?? (hardware && device.available ? tr('调色预览 · WebGL 2') : tr('调色预览 · CPU'))}</b>
            <p>WebGL · {tr(device.renderer || device.reason || 'WebGL 预览设备不可用')}{device.renderer && device.reason && ' · ' + tr(device.reason)}</p>
            <button className="primary" style={{ padding: '6px 12px' }} onClick={() => openModels()}>
              {tr('管理本地模型')}
            </button>
            {original && <p>{tr('当前工作图 {0} × {1} 像素', original.width, original.height)}</p>}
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
              {tr('优先使用高性能显卡')}
            </label>
            {desktop && <VisionDevice enabled={hardware} />}
            <p>
              {tr('生成模型单独选择设备。')}
            </p>
            <p>{tr('缓存按可用内存调整。识别按需启动，导出逐张处理。')}</p>
            {desktop && (
              <>
                <label>
                  {tr('内存模式')}
                  <select
                    aria-label={tr('内存模式')}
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
                    <option value="auto">{tr('自动 · 根据物理内存')}</option>
                    <option value="compact">{tr('节省显存与内存')}</option>
                    <option value="standard">{tr('标准模式')}</option>
                  </select>
                </label>
                <small role="status">
                  {memoryError
                    ? tr('无法保存设置，请检查本机目录权限。')
                    : memory !== desktop.memoryProfile
                      ? tr('已保存，重新打开软件后生效。')
                      : tr('节省模式下使用工作图预览，原尺寸导出不受影响。')}
                </small>
              </>
            )}
          </div>
        </Popup>
      )}
      {modal === 'remove' && (
        <Popup title="移出项目" close={close}>
          <b>
            {tr('从「{0}」移出 {1} 张照片？', projectTitle(project), removing.length)}
          </b>
          <p>{tr('将移除所选照片的项目记录，清空本次项目的撤销历史。磁盘原片保持不变。此操作无法撤销。')}</p>
          <div className="name-form" style={{ justifyContent: 'flex-end', gap: 24 }}>
            <button onClick={close}>{tr('取消')}</button>
            <button
              className="primary"
              onClick={() => {
                close()
                s.remove(removing)
              }}
            >
              {tr('确认移出')}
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
          layersOnly={layersOpen && modal === 'sync' && !!current.edit.layers?.length}
          current={syncFrom}
          photos={photos}
          selected={selected}
          onSave={(preset) => {
            s.setLibrary((prev) => ({
              ...prev,
              presets: [{ ...preset, name: uniquePresetName(preset.name, prev.presets) }, ...prev.presets],
            }))
            close()
            say(tr('已保存至「预设 · 全部」'))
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
          active={current}
          activePreview={committed && (fitted
            ? <PhotoCanvas image={fitted} />
            : <PhotoCanvas image={committed} crop={preview.crop ?? undefined} layers={preview.layers} />)}
          foreground={!!(draft || dragging || panelBusy || busy.current || autoGuard.pending || precisionPending ||
            finishPreview || quickLooks || ws.preview ||
            looksJob.pending || notice || s.importing || s.backgroundImport)}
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
