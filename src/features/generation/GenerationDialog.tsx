import { tr, locale } from '../../i18n/index'
import { useState, useReducer, useMemo, useLayoutEffect, useRef, useCallback } from 'react'
import { createPortal } from 'react-dom'
import {
  Box,
  Check,
  ChevronRight,
  CircleAlert,
  Eraser,
  FileImage,
  Fullscreen,
  ImagePlus,
  Layers,
  Images,
  LoaderCircle,
  Paintbrush,
  Play,
  Square,
  Workflow as FlowIcon,
  WandSparkles,
  X,
} from 'lucide-react'
import { sizeOf, type Photo } from '../../core/model'
import { canvas as createCanvas, outputFor, resize } from '../../engine/render'
import { scenePhoto } from '../../engine/generation/photoLayers'
import { usePhotoInput } from './usePhotoInput'
import {
  chooseMode,
  chooseRegionTask,
  allowsReference,
  regionTaskOf,
  defaultPlacement,
  defaults,
  hasMask,
  modes,
  type Step,
  type FlowMode,
  type FlowEntry,
  type RegionTask,
  type Workflow,
} from '../../engine/generation/workflow'
import {
  compose,
  extensionFrame,
  makeLayer,
  photoLayer,
  pngData,
  type Candidate,
} from '../../engine/generation/compose'
import { sanitizePlacement } from '../../engine/generation/alpha'
import { reuseLayerImage, type Layer } from '../../engine/layers'
import { needsMaster, saveImageLayer } from '../../engine/layerMasters'
import { photoFrame } from '../../engine/layerGeometry'
import { extended, layout, entire, canComposite, type Box as Bounds } from '../../engine/generation/geometry'
import { patchArea, stampLayout } from '../../engine/generation/patch'
import { desktop, type Source } from '../../platform/desktop'
import type { Variant } from '../../platform/generation'
import type { SelectionTool } from '../../engine/generation/marks'
import { isPointTool } from '../../engine/generation/object'
import ModelCenter from '../models/ModelCenter'
import DetailControls, {
  AdvancedDetail,
  autoBackgroundDetail,
  BackgroundDetailToggle,
} from './DetailControls'
import type { Enhanced } from '../../engine/generation/enhance'
import {
  generatedTarget,
  generationBox,
  recommendedSize,
  samplingSource,
  sizeText,
  upscalePlan,
  type SuperModel,
} from '../../engine/generation/quality'
import {
  Bar,
  InferenceControls,
  PaintControls,
  PromptControls,
  ReferencePicker,
  RegionChooser,
  Section,
} from './Controls'
import GenerationModels, {
  engineBlockReason,
  licenseWarning,
  messageOf,
  readyToCheck,
  requiredFiles,
  useGeneration,
} from './GenerationModels'
import WorkflowShelf from './WorkflowShelf'
import WorkflowPath, { JobStatus } from './WorkflowPath'
import WorkspaceView from './WorkspaceView'
import { useJob } from './useJob'
import { useSelection, type SelectionSnapshot } from './useSelection'
import { initialDraft, updateDraft } from './draft'
import { createReferenceReader, type Reference } from './reference'
import { candidateChanges, candidateTitle } from './candidateState'
import { limitPatchSelection } from './patchSelection'
import './workflow.css'
import './candidateState.css'

type Props = FlowEntry & {
  photo?: Photo
  image?: HTMLCanvasElement
  gpu: boolean
  onClose: () => void
  onAdd: (source: Source) => Promise<void>
  onLayer: (item: Layer) => void
}
type Trial = Candidate & {
  selection?: SelectionSnapshot
  reference?: Reference
  compact: boolean
  thumbnail: string
}
const modeIcons = {
  edit: WandSparkles,
  fill: Paintbrush,
  insert: Layers,
  background: Images,
  extend: Fullscreen,
  draw: ImagePlus,
}
function ModelsPopup({
  variant,
  choose,
  close,
}: {
  variant?: Variant
  choose: (v: Variant) => void
  close: () => void
}) {
  const node = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = node.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      className="model-center gw-model-pop"
      aria-label={tr('管理生成模型')}
      ref={node}
      onCancel={(e) => {
        e.preventDefault()
        e.stopPropagation()
        close()
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header>
        <Box size={16} />
        <strong>{tr('生成模型')}</strong>
        <small>{tr('模型与算法')}</small>
        <button aria-label={tr('关闭生成设置')} onClick={close}>
          <X size={18} />
        </button>
      </header>
      <GenerationModels initial={variant} choose={choose} />
    </dialog>
  )
}
function viewSize(full: Photo | undefined, w: Workflow) {
  if (!full || w.mode === 'draw') return
  const size = sizeOf(full)
  return w.mode === 'extend' ? extended(size, w) : size
}
function previewSize(w: Workflow, src: HTMLCanvasElement | undefined, frame?: Bounds) {
  try {
    if (w.mode === 'fill' && !frame) return
    const { inference } = layout(src ?? { width: 1, height: 1 }, w, frame ?? entire)
    return inference
  } catch {
    return
  }
}
export default function GenerationDialog({
  photo,
  image,
  mode,
  regionTask,
  initialTemplate,
  gpu,
  onClose,
  onAdd,
  onLayer,
}: Props) {
  const node = useRef<HTMLDialogElement>(null)
  const aside = useRef<HTMLElement>(null)
  const { state: s, error: bootError, update: updateEngine, warn: warnBoot } = useGeneration()
  const [error, warn] = useState('')
  const job = useJob(warn)
  const [{ workflow: configured, compact, pending }, dispatch] = useReducer(
    updateDraft,
    { mode, regionTask, initialTemplate, compact: !!desktop?.compact },
    initialDraft,
  )
  const [adaptive, automatic] = useState(true)
  const recommended = recommendedSize(
    s?.plan.resolution ?? configured.resolution,
    s?.hardware,
    compact,
    photo && configured.mode !== 'draw' ? sizeOf(photo) : undefined,
  )
  const w = adaptive ? { ...configured, resolution: recommended } : configured
  const [refImage, setReference] = useState<Reference>()
  const [reading, setReading] = useState(false)
  const [referenceReader] = useState(() =>
    createReferenceReader({ canvas: createCanvas, accept: setReference, loading: setReading, warn }),
  )
  const [history, setHistory] = useState<Trial[]>([])
  const [current, pick] = useState<Trial>()
  const [maskEdited, setMaskEdited] = useState(false)
  const [peek, hold] = useState(false)
  const [keep, full] = useState(true)
  const [acceptPreview, allowPreview] = useState(false)
  const [saving, write] = useState(false)
  const [setup, settings] = useState(false)
  const [auxiliaryModel, showModel] = useState<SuperModel | 'sam-decoder'>()
  const [preserveTexture, setPreserveTexture] = useState(false)
  const [autoBackground, setAutoBackground] = useState(true)
  const [lightOnly, setLightOnly] = useState(false)
  const [enhanced, setEnhanced] = useState<Enhanced>()
  const [enhancing, showEnhanced] = useState(false)
  const [comparison, compare] = useState(false)
  const [showPath, showWorkflow] = useState(false)
  const [soloLayer, inspect] = useState(false)
  const [step, focus] = useState<Step>(
    mode === 'fill' || mode === 'background' || (w.region === 'clothing' && photo?.edit.garment)
      ? 'region'
      : 'prompt',
  )
  const [brush, tool] = useState<SelectionTool | null>(mode === 'fill' ? 'add' : null)
  const taskDrafts = useRef<Partial<Record<RegionTask, Pick<Workflow, 'prompt' | 'name' | 'feather'>>>>({})
  const [diameter, radius] = useState(60)
  const locked = !!job.progress || saving
  const input = usePhotoInput(image, photo)
  const { source } = input
  const needsPhoto = w.mode !== 'draw' && !source
  const clearTrial = useCallback(() => {
    compare(false)
    setMaskEdited(false)
    setEnhanced(undefined)
    showEnhanced(false)
    inspect(false)
    pick(undefined)
    warn('')
  }, [])
  const editMask = useCallback(() => {
    if (w.mode !== 'fill' && w.mode !== 'background') return clearTrial()
    setMaskEdited(true)
    // Both the background plate and fill can be recomposited. The latter
    // must stay inside its original mask, even if new brush marks go beyond it.
    compare(false)
    inspect(false)
    warn('')
  }, [clearTrial, w.mode])
  const selection = useSelection(source, w, gpu, editMask, photo?.edit)
  // The selection hook restores marks after the render which selects a trial.
  // Use the trial's own mask until there is an actual edit on that trial.
  const activeMask = maskEdited ? selection.mask : current?.mask
  const patchSelection = useMemo(
    () => (current?.layer === 'patch' ? limitPatchSelection(current.mask, activeMask) : undefined),
    [current, activeMask],
  )
  const patchNotice =
    patchSelection?.state === 'expanded'
      ? '选区已扩大，重新生成后生效。也可撤销或擦除新增区域。'
      : patchSelection?.state === 'empty'
        ? '选区为空。撤销擦除或点候选缩略图恢复。'
        : undefined
  const patchBlocked = !!patchSelection && (!!patchNotice || selection.loading || selection.object.busy)
  const erasingPatch = !!patchSelection?.mask && brush === 'remove'
  const useLight = lightOnly && !!current?.lighting
  // Judge the candidate being saved, even if a new prompt is already in the editor.
  const lightWarning =
    current?.workflow.mode === 'edit' &&
    current.workflow.region === 'all' &&
    current.workflow.prompt.trim() === defaults.prompt &&
    !current.reference &&
    !current.lighting
      ? '无法可靠提取光色。当前为生成画面，五官和纹理可能已改变。'
      : undefined
  const selected = useMemo(() => {
    if (current && patchSelection && patchSelection.state !== 'same')
      return patchSelection.mask ? { ...current, mask: patchSelection.mask } : undefined
    if (current?.layer === 'backdrop' && activeMask && activeMask !== current.mask)
      return { ...current, mask: activeMask }
    if (current?.lighting && !useLight) return { ...current, lighting: undefined }
    return current
  }, [current, patchSelection, activeMask, useLight])
  const missingBackdropMask =
    current?.layer === 'backdrop' && (selection.loading || selection.empty || selection.object.busy)
  const { object } = selection
  const canPoint = object.ready && (w.mode === 'fill' || w.mode === 'background')
  useLayoutEffect(() => {
    if (!isPointTool(brush)) return
    if (!canPoint) tool('add')
    else if (brush === 'point-remove' && !object.points.length) tool('point-add')
  }, [brush, canPoint, object.points.length])
  const before = useMemo(
    () =>
      w.mode === 'draw' ? undefined : source && w.mode === 'extend' ? extensionFrame(source, w) : source,
    [source, w.mode, w.side, w.extend],
  )
  const position = w.placement ?? defaultPlacement
  const output = viewSize(photo, w)
  const limited = !!output && !canComposite(output)
  const target = current
    ? generatedTarget(
        keep && output && !limited ? output : before,
        current.box,
        w.mode === 'insert' ? position : undefined,
        current.image,
      )
    : undefined
  const plan = current && !useLight ? upscalePlan(current.image, target, s?.hardware, compact) : undefined
  const enabled = !!(plan && enhancing && enhanced)
  const comparing = !!(
    plan &&
    enhanced &&
    current &&
    comparison &&
    !brush &&
    !soloLayer &&
    !locked &&
    !patchBlocked
  )
  const enhancedCandidate = useMemo(
    () => (selected && enhanced && !useLight ? { ...selected, image: enhanced.image } : undefined),
    [selected, enhanced, useLight],
  )
  const rendered = enabled ? enhancedCandidate : selected
  // Keep the two small composites independent. Toggling the comparison must
  // reveal exactly the original pixels without resampling or rerunning Qwen.
  const nativePreview = useMemo(
    () =>
      selected && (source || selected.workflow.mode === 'draw')
        ? compose(source, selected, w.feather, w.blend, w.placement)
        : undefined,
    [selected, source, w.feather, w.blend, w.placement],
  )
  const detailPreview = useMemo(
    () =>
      source && enhancedCandidate
        ? compose(source, enhancedCandidate, w.feather, w.blend, w.placement)
        : undefined,
    [enhancedCandidate, source, w.feather, w.blend, w.placement],
  )
  const after = enabled ? detailPreview : nativePreview
  const layerLayout = useMemo(() => {
    if (!rendered?.layer) return
    if (rendered.layer === 'patch' && rendered.mask && output) {
      const stamp = stampLayout(rendered.mask, output)
      return { size: stamp, area: stamp.area, reduced: stamp.reduced }
    }
    return { size: rendered.mask && output ? output : rendered.image }
  }, [rendered, output?.width, output?.height])
  const layerSize = layerLayout?.size
  const layerTooLarge = !!layerSize && (!canComposite(layerSize) || !!layerLayout?.reduced)
  const inspection = useMemo(
    () =>
      soloLayer && source && rendered?.layer && !brush
        ? layerSize && !needsMaster(layerSize)
          ? photoLayer(source, rendered, w.feather, output ?? source).image
          : makeLayer(source, rendered, w.feather, output)
        : undefined,
    [soloLayer, rendered, source, w.feather, brush, output?.width, output?.height, layerSize],
  )
  const regionFrame = useMemo(() => {
    const mask = selection.mask
    return w.mode === 'fill' && mask && !selection.empty
      ? generationBox(mask, w.regionTask, output)
      : undefined
  }, [w.mode, w.regionTask, selection.mask, selection.empty, output?.width, output?.height])
  const inference = previewSize(w, source, regionFrame)
  const size = inference ? sizeText(inference) : w.mode === 'fill' ? '请先选择区域' : '选择有效区域'
  const requestRegion =
    input.local && regionFrame && inference && photo && output
      ? {
          photo,
          local: input.local,
          box: regionFrame,
          sampled: samplingSource(
            input.local.image,
            input.local.crop,
            regionFrame,
            inference,
            output,
            sizeOf(photo, false),
            s?.hardware,
            compact,
          ),
        }
      : undefined
  const savingSize = keep && output && !limited ? output : after
  const changes = candidateChanges(current, w, refImage, compact)
  const previousResult = changes ? '将使用上次的候选结果。点「再生成」可更新画面。' : undefined
  const previousBadge = changes && (
    <small className="gw-prior" aria-hidden="true">
      {tr('旧结果')}
    </small>
  )
  const choices = s ? requiredFiles(s, w.variant) : []
  const usable = s && readyToCheck(s, w.variant)
  const device = s?.engine.options.find(option => option.device === s.engine.device)
  const reason = s && engineBlockReason(s, w.variant)
  const unavailable = !!reason && (!!device?.disabled || !!(s?.runtime && device?.checked))
  const loadError = (needsPhoto && input.error) || (s ? '' : bootError)
  const stateInfo = !s
    ? loadError
      ? '检查失败 · 打开设置重试'
      : '正在检查…'
    : reason
      ? reason
      : s.busy
        ? '正在准备模型'
        : usable
          ? choices.every((f) => f.state === 'ready')
            ? '已校验 · 可离线运行'
            : '文件就绪 · 运行前校验'
          : '需要准备模型'
  const modelInfo = tr(stateInfo) + ' · ' + tr(size)
  const needsMask = hasMask(w)
  useLayoutEffect(() => {
    const el = node.current!
    el.showModal()
    const reset = () => hold(false)
    window.addEventListener('blur', reset)
    return () => {
      window.removeEventListener('blur', reset)
      referenceReader.cancel()
      el.close()
    }
  }, [referenceReader])
  useLayoutEffect(() => {
    if (pending && s) dispatch({ type: 'ready', state: s })
  }, [s, pending])
  function closeModels() {
    settings(false)
    // The nested model picker has its own status request. A successful
    // retry there need not emit a state event in the outer dialog.
    if (!s)
      void desktop!.generation
        .models('status')
        .then(updateEngine)
        .catch((e) => warnBoot(messageOf(e)))
  }
  function changeTool(value: SelectionTool | null) {
    compare(false)
    if (!isPointTool(value) && object.busy) object.stop()
    tool(value)
  }
  function to(next: Step) {
    focus(next)
    if (next !== 'region') changeTool(null)
    else if (needsMask && !brush) tool('add')
    aside.current
      ?.querySelector('[data-step="' + next + '"]')
      ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }
  function load(next: Workflow, custom: boolean) {
    if (custom) automatic(false)
    referenceReader.cancel()
    dispatch({ type: custom ? 'restore' : 'template', workflow: next })
    if (next.mode !== w.mode || next.region !== w.region) {
      clearTrial()
      selection.reset()
    } else if (
      next.name !== w.name ||
      next.prompt !== w.prompt ||
      next.negative !== w.negative ||
      (w.mode === 'fill' && w.regionTask !== next.regionTask) ||
      (w.mode === 'extend' && (next.side !== w.side || next.extend !== w.extend))
    )
      clearTrial()
    const local = next.region === 'brush'
    changeTool(local ? 'add' : null)
    focus(local || (next.region === 'clothing' && photo?.edit.garment) ? 'region' : 'prompt')
    // A material swatch for a wall must not silently become the object
    // reference in a subsequent hand-held replacement.
    if (
      !allowsReference(next) ||
      next.mode !== w.mode ||
      (next.mode === 'fill' && (regionTaskOf(next) !== regionTaskOf(w) || next.prompt !== w.prompt))
    )
      setReference(undefined)
    aside.current?.scrollTo(0, 0)
  }
  function switchRegionTask(task: RegionTask) {
    const currentTask = regionTaskOf(w)
    taskDrafts.current[currentTask] = { prompt: w.prompt, name: w.name, feather: w.feather }
    load({ ...chooseRegionTask(w, task), ...taskDrafts.current[task] }, false)
  }
  function editMarks(redo = false) {
    if (selection.loading || (redo ? !selection.canRedo : !selection.dirty)) return
    if (redo) selection.redo()
    else selection.undo()
    if (!patchSelection || brush) to('region')
  }
  function change(patch: Partial<Workflow>) {
    if (patch.resolution !== undefined) automatic(false)
    if (patch.region !== undefined || patch.side !== undefined || patch.extend !== undefined) {
      clearTrial()
      tool(patch.region === 'brush' ? 'add' : null)
      focus('region')
    }
    dispatch({ type: 'change', patch })
    warn('')
  }
  function choose(candidate: Trial) {
    if (current !== candidate) {
      setEnhanced(undefined)
      showEnhanced(false)
    }
    compare(false)
    automatic(false)
    referenceReader.cancel()
    inspect(false)
    allowPreview(false)
    setMaskEdited(false)
    setLightOnly(
      !!candidate.lighting && candidate.workflow.prompt.trim() === defaults.prompt && !candidate.reference,
    )
    pick(candidate)
    dispatch({ type: 'restore', workflow: candidate.workflow, compact: candidate.compact })
    selection.restore(candidate.selection)
    setReference(candidate.reference)
    focus('mix')
    tool(null)
    warn('')
  }
  async function generate() {
    if (locked || needsPhoto || referenceReader.busy || selection.loading || object.busy) return
    if (!usable) {
      settings(true)
      return
    }
    if (selection.empty) {
      to('region')
      warn(w.mode === 'fill' ? tr('请先选中需要生成的区域') : tr('请先涂抹需要生成的区域'))
      return
    }
    tool(null)
    inspect(false)
    compare(false)
    const result = await job.start(w, source, selection.mask, refImage?.image, compact, requestRegion)
    if (result) {
      const trial: Trial = {
        ...result,
        selection: selection.snapshot,
        reference: refImage,
        compact,
        thumbnail: resize(result.image, 102).toDataURL(result.layer ? 'image/png' : 'image/jpeg', 0.84),
      }
      setHistory((prev) => [trial, ...prev].slice(0, 4))
      choose(trial)
      aside.current?.scrollTo(0, 0)
      const auto = autoBackgroundDetail(trial, {
        enabled: autoBackground,
        keep,
        output,
        hardware: s?.hardware,
        compact,
      })
      if (auto) {
        const improved = await job.detail(trial.image, auto.plan, auto.model, preserveTexture, gpu)
        if (improved) {
          setEnhanced(improved)
          showEnhanced(true)
        }
      }
    }
  }
  async function runDetail(model: SuperModel) {
    if (!current || !plan || locked || brush || patchBlocked) return
    inspect(false)
    compare(false)
    const result = await job.detail(current.image, plan, model, preserveTexture, gpu)
    if (result) {
      setEnhanced(result)
      showEnhanced(true)
    }
  }
  function close() {
    if (job.progress) {
      job.cancel()
      return
    }
    if (saving) return
    if (history.length && !window.confirm(tr('未加入项目的生成结果会丢失，确定关闭？'))) return
    onClose()
  }
  async function adopt() {
    if (
      !rendered ||
      !after ||
      locked ||
      patchBlocked ||
      missingBackdropMask ||
      (inspection ? layerTooLarge : limited && !acceptPreview)
    )
      return
    if (lightWarning && !window.confirm(tr('{0}\n\n确认将这张生成画面加入项目吗？', tr(lightWarning)))) return
    write(true)
    warn('')
    try {
      let canvas = inspection ?? after
      if (inspection && source && layerSize && needsMaster(layerSize))
        canvas = photoLayer(source, rendered, w.feather, output ?? source).image
      if (
        !inspection &&
        keep &&
        !limited &&
        output &&
        photo &&
        w.mode !== 'draw' &&
        (output.width !== after.width || output.height !== after.height)
      ) {
        const original = await outputFor(scenePhoto(photo), 0, false)
        canvas = compose(original, rendered, w.feather, w.blend, w.placement, true)
      }
      const png = await pngData(canvas)
      const entry = await desktop!.generation.adopt(png)
      await onAdd(entry)
    } catch (e) {
      warn(messageOf(e))
      write(false)
    }
  }
  async function addAsLayer() {
    if (
      !rendered?.layer ||
      !source ||
      locked ||
      !photo ||
      layerTooLarge ||
      patchBlocked ||
      missingBackdropMask
    )
      return
    write(true)
    try {
      const { image, area } = photoLayer(source, rendered, w.feather, output ?? source)
      const layer = await saveImageLayer(image, rendered.workflow.name, desktop!.storeLayerMaster)
      const placement =
        rendered.workflow.mode === 'insert'
          ? position
          : {
              x: 0.5,
              y: 0.5,
              size: 1,
              photoFrame: photoFrame(patchArea(photo.edit.crop, area)),
            }
      onLayer(reuseLayerImage(layer, { ...layer, ...placement, opacity: w.blend / 100 }))
    } catch (e) {
      warn(messageOf(e))
      write(false)
    }
  }
  const modeKeys = Object.keys(modes) as FlowMode[]
  const referenceField = allowsReference(w) && (
    <>
      <ReferencePicker
        reference={refImage}
        loading={reading}
        load={referenceReader.load}
        clear={() => {
          if (referenceReader.busy) referenceReader.cancel()
          else setReference(undefined)
        }}
      />
      {w.mode === 'fill' && refImage && (
        <p>
          {compact ? tr('参考图缩至 384 档。') : tr('参考图缩至 512 档。')}
          {tr('多图编码会增加内存和显存开销，小显存可先移除参考图。')}
        </p>
      )}
    </>
  )
  return createPortal(
    <dialog
      className={'gw-dialog' + (showPath ? ' gw-expanded' : '')}
      aria-label={tr('生成工作流')}
      ref={node}
      onCancel={(e) => {
        e.preventDefault()
        if (!setup && !auxiliaryModel) close()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        const target = e.target as HTMLElement
        if (setup || auxiliaryModel || target.closest('input,textarea,select')) return
        if (e.code === 'Space' && target.closest('.gw-title')) return
        if (e.code === 'Space' && before && (after || brush)) {
          e.preventDefault()
          hold(true)
        }
        if (!needsMask || locked || selection.loading || e.nativeEvent.isComposing) return
        const key = e.key.toLowerCase()
        if ((e.ctrlKey || e.metaKey) && (key === 'z' || key === 'y')) {
          e.preventDefault()
          editMarks(key === 'y' || e.shiftKey)
        }
        if (e.ctrlKey || e.altKey || e.metaKey) return
        if (key === 'b' || key === 'e' || (key === 'l' && w.mode === 'fill')) {
          to('region')
          changeTool(key === 'e' ? 'remove' : key === 'l' ? 'lasso' : 'add')
        }
        if (key === 'w' && canPoint) {
          to('region')
          tool('point-add')
        }
        if (
          (brush === 'add' || brush === 'remove') &&
          (e.code === 'BracketLeft' || e.code === 'BracketRight')
        ) {
          e.preventDefault()
          radius((v) =>
            Math.max(
              3,
              Math.min(256, v + (e.code === 'BracketLeft' ? -1 : 1) * Math.max(1, Math.round(v / 8))),
            ),
          )
        }
      }}
      onKeyUp={(e) => {
        e.stopPropagation()
        if (e.code === 'Space') hold(false)
      }}
    >
      <div className="gw-title">
        <WandSparkles size={18} />
        <strong>{tr('AI 生成')}</strong>
        <fieldset disabled={locked}>
          <WorkflowShelf
            value={w}
            noSource={!source}
            onLoad={load}
            onRename={(name) => change({ name })}
            warn={warn}
          />
        </fieldset>
        <span>{tr('本机处理')}</span>
        <button
          className="gw-path-switch"
          aria-expanded={showPath}
          aria-label={showPath ? tr('收起工作流') : tr('查看工作流')}
          onClick={() => showWorkflow(!showPath)}
          title={tr('查看工作流，点击节点可跳到对应设置')}
        >
          <FlowIcon size={14} />
          <span>{showPath ? tr('收起工作流') : tr('查看工作流')}</span>
        </button>
        <button
          className="gw-close"
          aria-label={tr('关闭工作流')}
          title={job.progress ? tr('停止当前生成') : tr('关闭 AI 生成')}
          disabled={saving}
          onClick={close}
        >
          <X size={18} />
        </button>
      </div>
      <div className="gw-grid">
        <main className="gw-left">
          <nav className="gw-modes" aria-label={tr('生成方式')}>
            {modeKeys.map((id) => {
              const Icon = modeIcons[id]
              return (
                <button
                  key={id}
                  aria-pressed={w.mode === id}
                  disabled={locked || (!source && id !== 'draw')}
                  onClick={() => {
                    if (id !== w.mode) load(chooseMode(w, id), false)
                  }}
                >
                  <Icon size={15} />
                  {tr(modes[id])}
                </button>
              )
            })}
          </nav>
          <WorkspaceView
            key={w.mode + (inspection ? '-asset' : comparing ? '-enhance' : '')}
            detailComparison={comparing}
            placement={
              w.mode === 'insert' && !inspection && !locked && !comparing
                ? {
                    ...position,
                    aspect: current ? current.image.width / current.image.height : 1,
                    change: (update) => change({ placement: sanitizePlacement({ ...position, ...update }) }),
                  }
                : undefined
            }
            splitByDefault={comparing || w.mode === 'edit' || w.mode === 'background' || w.mode === 'fill'}
            before={comparing ? current?.image : inspection ? undefined : before}
            emptyPhoto={
              needsPhoto
                ? input.error
                  ? '无法合成已有图层'
                  : input.waiting
                    ? '正在合成已有图层…'
                    : '正在读取照片…'
                : undefined
            }
            after={comparing ? enhanced?.image : (inspection ?? after)}
            eraseOnResult={erasingPatch}
            title={
              comparing
                ? 'AI 超分'
                : inspection
                  ? '透明图层'
                  : brush || (step === 'region' && !after && selection.overlay)
                    ? w.mode === 'background' && isPointTool(brush)
                      ? '点选保护前景 · 红色为换景区'
                      : '红色为选区'
                    : after
                      ? '生成结果'
                      : w.mode === 'extend'
                        ? '待延展区域'
                        : '当前照片'
            }
            brush={locked || selection.loading ? null : brush}
            object={
              canPoint
                ? {
                    points: object.points,
                    completed: object.completed,
                    add: object.add,
                  }
                : undefined
            }
            focusBox={!inspection && !comparing ? (layerLayout?.area ?? regionFrame) : undefined}
            diameter={diameter}
            peek={peek}
            onPeek={hold}
            overlay={brush || (step === 'region' && !after) ? selection.overlay : undefined}
            onStroke={selection.add}
          />
          <WorkflowPath
            value={w}
            active={step}
            change={to}
            event={job.progress}
            hasResult={!!after}
            hasRef={!!refImage}
          />
        </main>
        <div className="gw-right">
          <aside ref={aside}>
            <fieldset disabled={locked}>
              {history.length > 0 && (
                <Section title="候选结果" active={step === 'mix'} id="mix">
                  <div className="gw-candidates">
                    {history.map((item, i) => (
                      <button
                        key={i}
                        aria-label={tr('结果 {0}', (i + 1))}
                        title={candidateTitle(item)}
                        aria-pressed={item === current}
                        onClick={() => choose(item)}
                      >
                        <img alt="" src={item.thumbnail} />
                      </button>
                    ))}
                  </div>
                  {current ? (
                    <>
                      <p title={current.device}>
                        {tr('本次推理')} {current.seconds} {tr('秒　·　显存分配峰值')} {(current.peakMiB / 1024).toFixed(2)}{' '}
                        GiB
                      </p>
                      {current.reused?.process && (
                        <p className="gw-reuse">
                          {tr('已复用{0}', [
                            current.reused.encoder && tr('指令编码器'),
                            current.reused.diffusion && tr('扩散模型'),
                            current.reused.vae && tr('图像编解码器'),
                          ].filter(Boolean).join(locale() === 'zh-CN' ? '、' : ', ') || tr('本机推理进程'))}
                        </p>
                      )}
                      {current.lighting && (
                        <label className="gw-check">
                          <input
                            type="checkbox"
                            checked={useLight}
                            onChange={(e) => {
                              compare(false)
                              setLightOnly(e.target.checked)
                            }}
                          />
                          {tr('只应用光色')}<span>{tr('保留原片纹理与五官')}</span>
                        </label>
                      )}
                      {lightWarning && (
                        <div className="gw-light-fallback" role="alert">
                          <strong>{tr('「只应用光色」不可用')}</strong>
                          {tr(lightWarning)}
                        </div>
                      )}
                      <DetailControls
                        original={current}
                        target={useLight ? undefined : target}
                        plan={plan}
                        result={enhanced}
                        enabled={enabled}
                        comparing={comparing}
                        disabled={!!brush || patchBlocked}
                        start={runDetail}
                        select={(active) => {
                          compare(false)
                          showEnhanced(active)
                        }}
                        compare={() => {
                          inspect(false)
                          compare(!comparing)
                        }}
                        models={showModel}
                        preserve={preserveTexture}
                      />
                      {current.layer && (
                        <>
                          <div className="gw-inline gw-layer-preview">
                            <button
                              aria-pressed={!!inspection}
                              disabled={!!brush || patchBlocked}
                              onClick={() => {
                                compare(false)
                                inspect(!soloLayer)
                              }}
                            >
                              <Layers size={14} />
                              {inspection ? tr('看合成') : tr('看透明层')}
                            </button>
                            <button
                              disabled={
                                !!brush ||
                                w.blend === 0 ||
                                layerTooLarge ||
                                missingBackdropMask ||
                                patchBlocked
                              }
                              onClick={addAsLayer}
                              title={
                                tr(previousResult) ??
                                (w.mode === 'insert'
                                  ? tr('保留透明通道，在图层面板继续移动和缩放')
                                  : tr('透明图层随本张照片裁剪、旋转和翻转'))
                              }
                            >
                              {tr('添加为图层')}{previousBadge}
                            </button>
                          </div>
                          {current.layer === 'patch' ? (
                            <div className="gw-inline gw-matte">
                              <button
                                aria-keyshortcuts="E"
                                aria-pressed={brush === 'remove'}
                                disabled={selection.loading || selection.empty}
                                title={tr('直接在生成结果上擦回原片，可撤销 · E')}
                                onClick={() => {
                                  to('region')
                                  changeTool('remove')
                                }}
                              >
                                <Eraser size={14} />
                                {tr('擦除多余内容')}
                              </button>
                              <span>
                                {patchSelection?.state === 'trimmed' ? tr('已按新选区合成') : tr('局部补片')}
                              </span>
                            </div>
                          ) : (
                            <p className="gw-matte">
                              {current.layer === 'backdrop'
                                ? missingBackdropMask
                                  ? tr('请先选中要更换的背景')
                                  : tr('完整背景 · 修改选区可直接重新合成')
                                : current.layer === 'selection'
                                  ? tr('模型未输出有效透明底，已按原选区合成。')
                                  : current.layer === 'bounded'
                                    ? tr('模型返回的图层超出原选区，已限制范围。')
                                    : w.mode === 'insert'
                                      ? tr('原生透明物件 · 可在画面中拖动和缩放')
                                      : tr('原生透明图层 · 已保护原选区外的像素')}
                            </p>
                          )}
                          {layerTooLarge ? (
                            <p className="gw-hint">{tr('图层超过 6400 万像素或长边 16384，请先裁剪或缩小选区。')}</p>
                          ) : (
                            layerSize && (
                              <p className="gw-layer-size">
                                {tr('图层')} {sizeText(layerSize)}
                                {needsMaster(layerSize) ? tr(' · 导出使用高清原层') : ''}
                              </p>
                            )
                          )}
                        </>
                      )}
                      <button
                        className="gw-seed"
                        title={tr('使用这次的种子复算')}
                        onClick={() => change({ seed: current.workflow.seed, random: false })}
                      >
                        {w.random ? tr('复用种子') : tr('固定种子')}　{current.workflow.seed}
                      </button>
                      {w.mode !== 'draw' && w.mode !== 'extend' && (
                        <Bar
                          label="融合强度"
                          value={w.blend}
                          change={(blend) => change({ blend })}
                          unit="%"
                        />
                      )}
                      {needsMask && (
                        <Bar
                          label="边缘羽化"
                          max={48}
                          value={w.feather}
                          change={(feather) => change({ feather })}
                        />
                      )}
                      {inspection ? (
                        <p>{tr('透明 PNG ·')} {sizeText(layerSize ?? inspection)}　{tr('不含原片')}</p>
                      ) : limited && after && output ? (
                        <>
                          <p className="gw-hint">
                            {tr('原尺寸')} {output.width} × {output.height} {tr('超过合成上限（6400 万像素，长边 16384）。')}
                            {w.mode === 'extend' ? tr('可减小延伸比例后重新生成。') : tr('可先裁剪原片。')}
                          </p>
                          <label className="gw-check">
                            <input
                              type="checkbox"
                              checked={acceptPreview}
                              onChange={(e) => allowPreview(e.target.checked)}
                            />
                            {tr('使用预览尺寸保存')}{' '}
                            <span>
                              {after.width} × {after.height}
                            </span>
                          </label>
                        </>
                      ) : (
                        output &&
                        after &&
                        (output.width !== after.width || output.height !== after.height) && (
                          <label className="gw-check">
                            <input type="checkbox" checked={keep} onChange={(e) => full(e.target.checked)} />
                            {tr('按原片尺寸合成')}
                          </label>
                        )
                      )}
                      {!inspection && !patchBlocked && savingSize && (!limited || acceptPreview) && (
                        <p>
                          {tr('另存 PNG ·')} {savingSize.width} × {savingSize.height}　{tr('保留原片')}
                        </p>
                      )}
                    </>
                  ) : (
                    <p>{tr('点击缩略图可恢复最近 4 次生成的参数、参考图和选区。')}</p>
                  )}
                </Section>
              )}
              {source && w.mode !== 'draw' && (showPath || w.mode !== 'fill') && (
                <Section
                  title={w.mode === 'background' || w.mode === 'insert' ? '合成原片' : '输入照片'}
                  active={step === 'source'}
                  id="source"
                >
                  <div className="gw-photo">
                    <FileImage size={15} />
                    <span>{photo?.name}</span>
                    <small>{input.registered ? tr('含 {0} 个贴合图层', input.registered) : tr('当前效果')}</small>
                  </div>
                  {referenceField}
                </Section>
              )}
              {w.mode !== 'draw' && (
                <Section
                  title={
                    w.mode === 'fill'
                      ? '局部重绘'
                      : w.mode === 'extend'
                        ? '扩图设置'
                        : w.mode === 'insert'
                          ? '放置物件'
                          : '区域控制'
                  }
                  active={step === 'region'}
                  id="region"
                >
                  {w.mode === 'fill' && <RegionChooser value={w} choose={switchRegionTask} />}
                  <PaintControls
                    value={w}
                    change={change}
                    eraser={(v) => {
                      changeTool(v)
                      focus('region')
                    }}
                    brush={brush}
                    object={
                      w.mode === 'fill' || canPoint
                        ? {
                            ready: object.ready,
                            busy: object.busy,
                            count: object.points.length,
                            clear: () => {
                              object.clear()
                              tool('point-add')
                            },
                            stop: object.stop,
                            models: () => showModel('sam-decoder'),
                          }
                        : undefined
                    }
                    size={radius}
                    diameter={diameter}
                    busy={selection.loading}
                    empty={selection.empty}
                    undo={() => editMarks()}
                    canRedo={selection.canRedo}
                    redo={() => editMarks(true)}
                    protect={
                      selection.protect
                        ? () => {
                            to('region')
                            void selection.protect!()
                          }
                        : undefined
                    }
                    dirty={selection.dirty}
                    reset={() => {
                      selection.reset()
                      editMask()
                    }}
                    done={() => to('prompt')}
                    erase={() => to('region')}
                  />
                  {selection.garment && (
                    <div className="gw-inline gw-clothing-mask">
                      <span role="status">{tr(selection.garment.hint)}</span>
                      <button
                        disabled={selection.loading || !selection.garment.canSwitch}
                        title={
                          selection.garment.redetected
                            ? tr('恢复这张照片上已有的衣物选区，保留当前工作流内的手绘修正。')
                            : selection.garment.canSwitch
                              ? tr('重新识别会忽略原衣物保护范围，仅影响本次工作流。')
                              : tr('重新识别需在模型中心安装智能选区。当前选区和手绘不需要模型。')
                        }
                        onClick={() => {
                          focus('region')
                          void selection.garment?.toggle()
                        }}
                      >
                        {selection.garment.redetected ? tr('沿用衣物选区') : tr('重新识别')}
                      </button>
                    </div>
                  )}
                  {selection.problem && <p className="gw-hint">{tr(selection.problem)}</p>}
                </Section>
              )}
              <Section
                title={w.mode === 'draw' ? '场景描述' : w.mode === 'background' ? '背景描述' : '修图指令'}
                active={step === 'prompt'}
                id="prompt"
              >
                <PromptControls value={w} change={change} />
                {w.mode === 'fill' && !showPath && referenceField}
              </Section>
              <Section title="生成设置" active={step === 'model'} id="model">
                <InferenceControls
                  value={w}
                  adaptive={adaptive}
                  automatic={() => automatic(true)}
                  change={change}
                  compact={compact}
                  toggle={(value) => dispatch({ type: 'compact', value })}
                  description={modelInfo}
                  manage={() => settings(true)}
                >
                  {w.mode === 'background' && (
                    <BackgroundDetailToggle
                      enabled={autoBackground}
                      change={setAutoBackground}
                      keep={keep}
                      output={output}
                      disabled={locked}
                    />
                  )}
                  {w.mode !== 'draw' && (!current || plan) && (
                    <AdvancedDetail
                      plan={plan}
                      preserve={preserveTexture}
                      change={setPreserveTexture}
                      result={enhanced}
                      disabled={!!brush || patchBlocked}
                      start={runDetail}
                      models={showModel}
                    />
                  )}
                </InferenceControls>
                {inference && (
                  <p className="gw-sample-info">
                    {current ? tr('下次生成') : tr('千问原生')} <b>{tr(size)}</b>
                    {requestRegion && output
                      ? tr(' · 原片取景 {0}', sizeText(generatedTarget(output, requestRegion.box)!))
                      : ''}
                    {requestRegion?.sampled.constrained ? tr('。当前内存档采用编辑预览取景。') : ''}
                  </p>
                )}
                {w.resolution === 1536 && (
                  <p className="gw-hint">
                    {tr('试验档 · 多图输入占用更高。如显存不足，请改用 1280 或开启节省显存。')}
                  </p>
                )}
                {w.resolution > recommended && !adaptive && w.resolution !== 1536 && (
                  <p>{tr('当前高于自动建议的')} {recommended} {tr('档，请留意显存。')}</p>
                )}
                {limited && !current && (
                  <p className="gw-hint">
                    {tr('当前画幅超出原尺寸合成上限。')}
                    {w.mode === 'extend'
                      ? tr('请减小延伸比例，或生成后选择预览尺寸保存。')
                      : tr('请先裁剪，或选择预览尺寸保存。')}
                  </p>
                )}
              </Section>
              {showPath && !history.length && (
                <Section title="输出" active={step === 'mix'} id="mix">
                  <p>
                    {tr('生成尺寸')} {tr(size)}{tr('。另存新图时保留原片，包含可见的贴合图层，忽略水印、独立素材和导出超清。')}
                  </p>
                </Section>
              )}
            </fieldset>
          </aside>
          <div className="gw-actions">
            {job.progress ? (
              <JobStatus event={job.progress} cancelled={job.cancelled} seconds={job.seconds} />
            ) : (
              <>
                {(error || loadError) && (
                  <div className="gw-error" role="alert">
                    {tr(error) || tr(loadError)}
                  </div>
                )}
                <div className="gw-license">
                  <CircleAlert size={14} />
                  {tr(licenseWarning)}
                </div>
                {patchNotice ? (
                  <div role="status" className="gw-candidate-note gw-patch-note">
                    {tr(patchNotice)}
                  </div>
                ) : (
                  changes && (
                    <div role="status" className="gw-candidate-note">
                      <span>
                        <strong>{tr('{0}已修改', changes)}</strong>{tr('，仍显示上次结果。')}
                        {!w.prompt.trim() ? tr('填写指令后点「再生成」更新。') : !usable
                          ? tr('准备模型后点「再生成」更新。')
                          : tr('点「再生成」更新。')}
                      </span>
                    </div>
                  )
                )}
              </>
            )}
            <div>
              {job.progress ? (
                <button disabled={job.cancelled} onClick={job.cancel}>
                  <Square size={14} />
                  {job.progress.stage === 'detail' ? tr('取消超分') : tr('取消生成')}
                </button>
              ) : (
                <button
                  className={usable ? 'primary is-intensive' : 'primary'}
                  title={unavailable ? tr(reason) : undefined}
                  disabled={
                    unavailable ||
                    locked ||
                    needsPhoto ||
                    !w.prompt.trim() ||
                    selection.loading ||
                    (selection.empty && (!!selection.garment || !!patchSelection)) ||
                    object.busy ||
                    reading ||
                    s?.busy
                  }
                  onClick={generate}
                >
                  {usable ? <Play size={14} /> : <Box size={14} />}
                  {unavailable ? tr('此设备不支持当前模型') : usable ? (after || patchSelection ? tr('再生成') : tr('开始生成')) : tr('准备生成模型')}
                  {!usable && !unavailable && <ChevronRight size={14} />}
                </button>
              )}
              {(after || patchSelection) && !job.progress && (
                <button
                  className="primary"
                  onClick={adopt}
                  title={tr(previousResult) ?? tr(lightWarning)}
                  disabled={
                    locked ||
                    !!brush ||
                    patchBlocked ||
                    missingBackdropMask ||
                    (inspection && layerTooLarge) ||
                    (!inspection &&
                      ((limited && !acceptPreview) ||
                        (w.blend === 0 && w.mode !== 'draw' && w.mode !== 'extend')))
                  }
                >
                  {saving ? <LoaderCircle size={15} className="mc-spin" /> : <Check size={16} />}
                  {saving ? tr('保存中…') : inspection ? tr('保存透明层') : tr('加入项目')}
                  {!saving && previousBadge}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
      {auxiliaryModel &&
        createPortal(
          <ModelCenter
            suggested={[auxiliaryModel]}
            feature={auxiliaryModel === 'sam-decoder' ? undefined : 'upscale'}
            gpu={gpu}
            close={() => showModel(undefined)}
          />,
          document.body,
        )}
      {setup && (
        <ModelsPopup
          variant={pending && !pending.variant ? undefined : w.variant}
          close={closeModels}
          choose={(variant) => {
            change({ variant })
            closeModels()
          }}
        />
      )}
    </dialog>,
    document.body,
  )
}
