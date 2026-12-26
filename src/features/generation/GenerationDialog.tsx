import { useState, useReducer, useMemo, useLayoutEffect, useRef, useCallback } from 'react'
import { createPortal } from 'react-dom'
import {
  Box,
  Check,
  ChevronRight,
  CircleAlert,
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
  makePatch,
  pngData,
  type Candidate,
} from '../../engine/generation/compose'
import { sanitizePlacement } from '../../engine/generation/alpha'
import { generatedLayerImage, reuseLayerImage, type Layer } from '../../engine/layers'
import { photoFrame } from '../../engine/layerGeometry'
import {
  extended,
  layout,
  focusBox,
  entire,
  canComposite,
  type Box as Bounds,
} from '../../engine/generation/geometry'
import { patchArea, stampLayout } from '../../engine/generation/patch'
import { desktop, type Source } from '../../platform/desktop'
import type { Variant } from '../../platform/generation'
import type { SelectionTool } from '../../engine/generation/marks'
import { isPointTool } from '../../engine/generation/object'
import ModelCenter from '../models/ModelCenter'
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
import './workflow.css'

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
      aria-label="管理生成模型"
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
        <strong>生成模型</strong>
        <small>模型与算法</small>
        <button aria-label="关闭生成设置" onClick={close}>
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
    if (w.mode === 'fill' && !frame) return '请先选择区域'
    const { inference } = layout(src ?? { width: 1, height: 1 }, w, frame ?? entire)
    return inference.width + ' × ' + inference.height
  } catch {
    return '选择有效区域'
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
  const [{ workflow: w, compact, pending }, dispatch] = useReducer(
    updateDraft,
    { mode, regionTask, initialTemplate, compact: !!desktop?.compact },
    initialDraft,
  )
  const [refImage, setReference] = useState<Reference>()
  const [reading, setReading] = useState(false)
  const [referenceReader] = useState(() =>
    createReferenceReader({ canvas: createCanvas, accept: setReference, loading: setReading, warn }),
  )
  const [history, setHistory] = useState<Trial[]>([])
  const [current, pick] = useState<Trial>()
  const [peek, hold] = useState(false)
  const [keep, full] = useState(true)
  const [acceptPreview, allowPreview] = useState(false)
  const [saving, write] = useState(false)
  const [setup, settings] = useState(false)
  const [pointModels, showPointModels] = useState(false)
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
    inspect(false)
    pick(undefined)
    warn('')
  }, [])
  const selection = useSelection(source, w, gpu, clearTrial, photo?.edit)
  const { object } = selection
  useLayoutEffect(() => {
    if (!isPointTool(brush)) return
    if (!object.ready) tool('add')
    else if (brush === 'point-remove' && !object.points.length) tool('point-add')
  }, [brush, object.ready, object.points.length])
  const before = useMemo(
    () =>
      w.mode === 'draw' ? undefined : source && w.mode === 'extend' ? extensionFrame(source, w) : source,
    [source, w.mode, w.side, w.extend],
  )
  const after = useMemo(
    () =>
      current && (source || current.workflow.mode === 'draw')
        ? compose(source, current, w.feather, w.blend, w.placement)
        : undefined,
    [current, source, w.feather, w.blend, w.placement],
  )
  const position = w.placement ?? defaultPlacement
  const output = viewSize(photo, w)
  const reducedPatch = useMemo(
    () =>
      current?.layer === 'patch' && current.mask && output
        ? stampLayout(current.mask, output).reduced
        : false,
    [current, output?.width, output?.height],
  )
  const inspection = useMemo(
    () =>
      soloLayer && source && current?.layer && !brush
        ? makeLayer(source, current, w.feather, output)
        : undefined,
    [soloLayer, current, source, w.feather, brush, output?.width, output?.height],
  )
  const regionFrame = useMemo(() => {
    const mask = selection.mask
    return w.mode === 'fill' && mask && !selection.empty
      ? focusBox(mask.alpha, mask, w.regionTask)
      : undefined
  }, [w.mode, w.regionTask, selection.mask, selection.empty])
  const size = previewSize(w, source, regionFrame)
  const limited = !!output && !canComposite(output)
  const savingSize = keep && output && !limited ? output : after
  const choices = s ? requiredFiles(s, w.variant) : []
  const usable = s && readyToCheck(s, w.variant)
  const loadError = (needsPhoto && input.error) || (s ? '' : bootError)
  const stateInfo = !s
    ? loadError
      ? '检查失败 · 打开设置重试'
      : '正在检查…'
    : !s.runtime
      ? '选择本地运行环境'
      : s.busy
        ? '正在准备模型'
        : usable
          ? choices.every((f) => f.state === 'ready')
            ? '已校验 · 可离线运行'
            : '文件就绪 · 运行前校验'
          : '需要准备模型'
  const modelInfo = stateInfo + ' · ' + size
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
    to('region')
  }
  function change(patch: Partial<Workflow>) {
    if (patch.region !== undefined || patch.side !== undefined || patch.extend !== undefined) {
      clearTrial()
      tool(patch.region === 'brush' ? 'add' : null)
      focus('region')
    }
    dispatch({ type: 'change', patch })
    warn('')
  }
  function choose(candidate: Trial) {
    referenceReader.cancel()
    inspect(false)
    allowPreview(false)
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
      warn(w.mode === 'fill' ? '请先选中需要生成的区域' : '请先涂抹需要生成的区域')
      return
    }
    tool(null)
    inspect(false)
    const local = w.mode === 'fill' ? input.local : undefined
    const result = await job.start(w, source, selection.mask, refImage?.image, compact, local)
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
    }
  }
  function close() {
    if (job.progress) {
      job.cancel()
      return
    }
    if (saving) return
    if (history.length && !window.confirm('未加入项目的生成结果会丢失，确定关闭？')) return
    onClose()
  }
  async function adopt() {
    if (!current || !after || locked || (limited && !acceptPreview && !inspection)) return
    write(true)
    warn('')
    try {
      let canvas = inspection ?? after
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
        canvas = compose(original, current, w.feather, w.blend, w.placement)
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
    if (!current?.layer || !source || locked || !photo) return
    write(true)
    try {
      const patch = current.layer === 'patch' ? makePatch(current, w.feather, output ?? source) : undefined
      const transparent = patch?.image ?? makeLayer(source, current, w.feather)
      const layer = await generatedLayerImage(transparent, current.workflow.name)
      const placement =
        current.workflow.mode === 'insert'
          ? position
          : {
              x: 0.5,
              y: 0.5,
              size: 1,
              photoFrame: photoFrame(patch ? patchArea(photo.edit.crop, patch.area) : photo.edit.crop),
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
          {compact ? '参考图缩至 384 档。' : '参考图缩至 512 档。'}
          多图编码会增加内存和显存开销，小显存可先移除参考图。
        </p>
      )}
    </>
  )
  return createPortal(
    <dialog
      className={'gw-dialog' + (showPath ? ' gw-expanded' : '')}
      aria-label="生成工作流"
      ref={node}
      onCancel={(e) => {
        e.preventDefault()
        if (!setup && !pointModels) close()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (setup || pointModels || (e.target as HTMLElement).closest('input,textarea,select')) return
        if (e.code === 'Space' && before && (after || brush)) {
          e.preventDefault()
          hold(true)
        }
        if (!needsMask || locked || selection.loading || e.nativeEvent.isComposing) return
        const key = e.key.toLowerCase()
        if (e.ctrlKey && (key === 'z' || key === 'y')) {
          e.preventDefault()
          editMarks(key === 'y' || e.shiftKey)
        }
        if (e.ctrlKey || e.altKey || e.metaKey) return
        if (key === 'b' || key === 'e' || (key === 'l' && w.mode === 'fill')) {
          to('region')
          changeTool(key === 'e' ? 'remove' : key === 'l' ? 'lasso' : 'add')
        }
        if (key === 'w' && w.mode === 'fill' && object.ready) {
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
        <FlowIcon size={18} />
        <strong>AI 修图</strong>
        <fieldset disabled={locked}>
          <WorkflowShelf value={w} noSource={!source} onLoad={load} warn={warn} />
        </fieldset>
        <span>本机处理</span>
        <button
          className="gw-path-switch"
          aria-expanded={showPath}
          onClick={() => showWorkflow(!showPath)}
          title="查看工作流，点击节点可跳到对应设置"
        >
          <FlowIcon size={14} />
          {showPath ? '收起工作流' : '查看工作流'}
        </button>
        <button aria-label="关闭工作流" disabled={saving} onClick={close}>
          <X size={18} />
        </button>
      </div>
      <div className="gw-grid">
        <main className="gw-left">
          <nav className="gw-modes" aria-label="生成方式">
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
                  {modes[id]}
                </button>
              )
            })}
          </nav>
          <WorkspaceView
            key={w.mode + (inspection ? '-asset' : '')}
            placement={
              w.mode === 'insert' && !inspection && !locked
                ? {
                    ...position,
                    aspect: current ? current.image.width / current.image.height : 1,
                    change: (update) => change({ placement: sanitizePlacement({ ...position, ...update }) }),
                  }
                : undefined
            }
            splitByDefault={w.mode === 'edit' || w.mode === 'background'}
            before={inspection ? undefined : before}
            emptyPhoto={
              needsPhoto
                ? input.error
                  ? '无法合成已有图层'
                  : input.waiting
                    ? '正在合成已有图层…'
                    : '正在读取照片…'
                : undefined
            }
            after={inspection ?? after}
            title={
              inspection
                ? '透明图层'
                : brush || (step === 'region' && !after && selection.overlay)
                  ? '红色为选区'
                  : after
                    ? '生成结果'
                    : w.mode === 'extend'
                      ? '待延展区域'
                      : '当前照片'
            }
            brush={locked || selection.loading ? null : brush}
            object={
              w.mode === 'fill' && object.ready
                ? {
                    points: object.points,
                    completed: object.completed,
                    add: object.add,
                  }
                : undefined
            }
            focusBox={!inspection ? regionFrame : undefined}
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
                        aria-label={'结果 ' + (i + 1)}
                        aria-pressed={item === current}
                        onClick={() => choose(item)}
                      >
                        <img alt="" title={item.workflow.name} src={item.thumbnail} />
                      </button>
                    ))}
                  </div>
                  {current ? (
                    <>
                      <p title={current.device}>
                        本次推理 {current.seconds} 秒　·　显存分配峰值 {(current.peakMiB / 1024).toFixed(2)}{' '}
                        GiB
                      </p>
                      {current.reused?.process && (
                        <p className="gw-reuse">
                          已复用
                          {[
                            current.reused.encoder && '指令编码器',
                            current.reused.diffusion && '扩散模型',
                            current.reused.vae && '图像编解码器',
                          ]
                            .filter(Boolean)
                            .join('、') || '本机推理进程'}
                        </p>
                      )}
                      {current.layer && (
                        <>
                          <div className="gw-inline gw-layer-preview">
                            <button
                              aria-pressed={!!inspection}
                              disabled={!!brush}
                              onClick={() => inspect(!soloLayer)}
                            >
                              <Layers size={14} />
                              {inspection ? '看合成' : '看透明层'}
                            </button>
                            <button
                              disabled={!!brush || w.blend === 0}
                              onClick={addAsLayer}
                              title={
                                w.mode === 'insert'
                                  ? '保留透明通道，在创意页继续移动和缩放'
                                  : '透明图层随本张照片裁剪、旋转和翻转'
                              }
                            >
                              添加为图层
                            </button>
                          </div>
                          <p className="gw-matte">
                            {current.layer === 'patch'
                              ? '局部补片 · 已按选区裁切，透明部分保留原图'
                              : current.layer === 'selection'
                                ? '模型未输出有效透明底，已按原选区合成。'
                                : current.layer === 'bounded'
                                  ? '模型返回的图层超出原选区，已限制范围。'
                                  : w.mode === 'insert'
                                    ? '原生透明物件 · 可在画面中拖动和缩放'
                                    : '原生透明图层 · 已保护原选区外的像素'}
                          </p>
                          {reducedPatch && (
                            <p className="gw-hint">
                              选区较大，透明补片会缩小。需要严格保留原尺寸边界时请在合成预览点「加入项目」。
                            </p>
                          )}
                        </>
                      )}
                      <button
                        className="gw-seed"
                        title="使用这次的种子复算"
                        onClick={() => change({ seed: current.workflow.seed, random: false })}
                      >
                        {w.random ? '复用种子' : '固定种子'}　{current.workflow.seed}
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
                        <p>
                          透明 PNG · {inspection.width} × {inspection.height}　不含原片
                        </p>
                      ) : limited && after && output ? (
                        <>
                          <p className="gw-hint">
                            原尺寸 {output.width} × {output.height} 超过合成上限（6400 万像素，长边 16384）。
                            {w.mode === 'extend' ? '可减小延伸比例后重新生成。' : '可先裁剪原片。'}
                          </p>
                          <label className="gw-check">
                            <input
                              type="checkbox"
                              checked={acceptPreview}
                              onChange={(e) => allowPreview(e.target.checked)}
                            />
                            使用预览尺寸保存{' '}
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
                            按原片尺寸合成
                          </label>
                        )
                      )}
                      {!inspection && savingSize && (!limited || acceptPreview) && (
                        <p>
                          另存 PNG · {savingSize.width} × {savingSize.height}　保留原片
                        </p>
                      )}
                      <p>
                        {w.mode === 'insert'
                          ? '位置、尺寸和融合强度可即时调整。'
                          : '更改指令或采样设置后请重新生成。'}
                      </p>
                    </>
                  ) : (
                    <p>点击缩略图可恢复最近 4 次生成的参数、参考图和选区。</p>
                  )}
                </Section>
              )}
              {source && w.mode !== 'draw' && (showPath || w.mode !== 'fill') && (
                <Section title="输入照片" active={step === 'source'} id="source">
                  <div className="gw-photo">
                    <FileImage size={15} />
                    <span>{photo?.name}</span>
                    <small>{input.registered ? '含 ' + input.registered + ' 个贴合图层' : '当前效果'}</small>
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
                      w.mode === 'fill'
                        ? {
                            ready: object.ready,
                            busy: object.busy,
                            count: object.points.length,
                            clear: () => {
                              object.clear()
                              tool('point-add')
                            },
                            stop: object.stop,
                            models: () => showPointModels(true),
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
                      clearTrial()
                    }}
                    done={() => to('prompt')}
                    erase={() => to('region')}
                  />
                  {selection.garment && (
                    <div className="gw-inline gw-clothing-mask">
                      <span role="status">{selection.garment.hint}</span>
                      <button
                        disabled={selection.loading || !selection.garment.canSwitch}
                        title={
                          selection.garment.redetected
                            ? '恢复这张照片上已有的衣物选区，保留当前工作流内的手绘修正。'
                            : selection.garment.canSwitch
                              ? '重新识别会忽略原衣物保护范围，仅影响本次工作流。'
                              : '重新识别需在模型中心安装智能选区。当前选区和手绘不需要模型。'
                        }
                        onClick={() => {
                          focus('region')
                          void selection.garment?.toggle()
                        }}
                      >
                        {selection.garment.redetected ? '沿用衣物选区' : '重新识别'}
                      </button>
                    </div>
                  )}
                  {selection.problem && <p className="gw-hint">{selection.problem}</p>}
                </Section>
              )}
              <Section
                title={w.mode === 'draw' ? '场景描述' : '修图指令'}
                active={step === 'prompt'}
                id="prompt"
              >
                <PromptControls value={w} change={change} />
                {w.mode === 'fill' && !showPath && referenceField}
              </Section>
              <Section title="生成设置" active={step === 'model'} id="model">
                <InferenceControls
                  value={w}
                  change={change}
                  compact={compact}
                  toggle={(value) => dispatch({ type: 'compact', value })}
                  description={modelInfo}
                  manage={() => settings(true)}
                />
                {limited && !current && (
                  <p className="gw-hint">
                    当前画幅超出原尺寸合成上限。
                    {w.mode === 'extend'
                      ? '请减小延伸比例，或生成后选择预览尺寸保存。'
                      : '请先裁剪，或选择预览尺寸保存。'}
                  </p>
                )}
              </Section>
              {showPath && !history.length && (
                <Section title="输出" active={step === 'mix'} id="mix">
                  <p>
                    生成尺寸 {size}。另存新图时保留原片，包含可见的贴合图层，忽略水印、独立素材和导出超清。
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
                    {error || loadError}
                  </div>
                )}
                <div className="gw-license">
                  <CircleAlert size={14} />
                  {licenseWarning}
                </div>
              </>
            )}
            <div>
              {job.progress ? (
                <button disabled={job.cancelled} onClick={job.cancel}>
                  <Square size={14} />
                  取消生成
                </button>
              ) : (
                <button
                  className={usable ? 'primary is-intensive' : 'primary'}
                  disabled={
                    locked ||
                    needsPhoto ||
                    !w.prompt.trim() ||
                    selection.loading ||
                    (selection.empty && !!selection.garment) ||
                    object.busy ||
                    reading ||
                    s?.busy
                  }
                  onClick={generate}
                >
                  {usable ? <Play size={14} /> : <Box size={14} />}
                  {usable ? (after ? '再生成' : '开始生成') : '准备生成模型'}
                  {!usable && <ChevronRight size={14} />}
                </button>
              )}
              {after && !job.progress && (
                <button
                  className="primary"
                  onClick={adopt}
                  disabled={
                    locked ||
                    !!brush ||
                    (!inspection &&
                      ((limited && !acceptPreview) ||
                        (w.blend === 0 && w.mode !== 'draw' && w.mode !== 'extend')))
                  }
                >
                  {saving ? <LoaderCircle size={15} className="mc-spin" /> : <Check size={16} />}
                  {saving ? '保存中…' : inspection ? '保存透明层' : '加入项目'}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
      {pointModels &&
        createPortal(
          <ModelCenter suggested={['sam-decoder']} gpu={gpu} close={() => showPointModels(false)} />,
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
