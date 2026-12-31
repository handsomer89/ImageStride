import { slices, writeBlob } from './writeBlob'
import type { OutputFit } from '../editor/outputFit'
import { prepareOutput } from '../../engine/precision/client'
import { exportResidentRevision, revisionOf } from '../../engine/precision/input'
import { exportController } from '../../platform/storage'
import { exportQueue } from './exportQueue'
import { exportReadAhead } from './readAhead'
import { monitor } from '../../app/previewMonitor'
import type { PrecisionBackend } from '../../engine/precision/pipeline'
import { precisionRoute } from '../../engine/precision/policy'
import { presetTitle } from '../presets/display'
import { recipeWarnings } from '../presets/feedback'
import { tr } from '../../i18n/index'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronLeft, ChevronRight, Download, FolderOpen, TriangleAlert, X } from 'lucide-react'
import { Zip, ZipPassThrough } from 'fflate'
import { method, preferred } from '../../platform/models'
import { detailFor, defaultRegions, type DetailSettings } from '../../engine/masks/detail'
import DetailReview from './DetailReview'
import ExportPicker from './ExportPicker'
import {
  loadExports,
  writeExports,
  planFiles,
  settingsForExport,
  type ExportLibrary,
  type ExportSettings,
  type OutputFormat,
  type OutputSize,
  type Naming,
} from './exportPresets'
import { supportsDetail, upscale } from '../../engine/detail'
import {
  OutputEncoder,
  outputKey,
  type EncodedPhoto,
  type RenderPhoto,
  type OutputRequest,
} from './encodeOutput'
import { fileSize, readLimit } from './jpegLimit'
import JpegLimitControls, { EncodedThumbnail, type LimitInput } from './JpegLimitControls'
import OutputProof from './OutputProof'
import ModelCenter, { useModels } from '../models/ModelCenter'
import { desktop } from '../../platform/desktop'
import { Thumbnail } from '../library/Thumbnail'
import type { Photo, Preset } from '../../core/model'
import type { ModelId } from '../../platform/modelTypes'
import { withPreset } from '../editor/recipe'
import { captureExport, pendingPhotos, type ExportTask, type Receipt } from './exportTask'
import ExportTaskView from './ExportTaskView'
import ExportLookPicker from './ExportLookPicker'
import {
  exportDetail,
  exportFrame,
  exportNeural,
  keepsAlpha,
  lookSize,
  outputDetail,
  outputDimensions,
  type ExportLook,
} from './exportLook'
import { prepareLook } from './prepareLook'
import './export.css'
import './export-plans.css'
import './export-task.css'
import './jpeg-limit.css'
export { ExportAction } from './ExportTaskView'
export { markExported, type ExportTask } from './exportTask'

type Props = {
  items: Photo[]
  presets: Preset[]
  accelerated: boolean
  foreground?: boolean
  activeId?: string
  open: boolean
  projectId: string
  projectName: string
  onTask: (task: ExportTask | null) => void
  onMinimize: () => void
  outputFit?: OutputFit
  render: RenderPhoto
  previewSource?: (photo: Photo, decoded?: HTMLCanvasElement, signal?: AbortSignal) => Promise<HTMLCanvasElement>
  onModels?: (id: ModelId) => void
  onClose: () => void
  onExported: (projectId: string, photos: Photo[]) => void
}
type Progress = { id: string; done: number; total: number; name: string; detail?: boolean }
type Trial = { photo: Photo; key: string; file?: EncodedPhoto; error?: string }
const noLimit: LimitInput = { enabled: false, unit: 'MiB', value: '2' }

// JPEG and PNG are already compressed. Stream stored entries into Blob chunks
// so a large batch doesn't require another contiguous JS buffer for the archive.
function archive() {
  const chunks: Blob[] = []
  let bytes = 0
  let complete = false
  let error: Error | null = null
  const zip = new Zip((err, data, final) => {
    if (err) {
      error = err
      return
    }
    chunks.push(new Blob([new Uint8Array(data)]))
    bytes += data.length
    complete = final
  })
  return {
    async add(name: string, blob: Blob, signal: AbortSignal) {
      if (bytes + blob.size > 0xff000000) throw new Error('ZIP 太大，请分批导出')
      const file = new ZipPassThrough(name)
      zip.add(file)
      for await (const { bytes, final } of slices(blob, signal)) {
        file.push(bytes, final)
        if (error) throw error
      }
    },
    finish() {
      zip.end()
      if (error) throw error
      if (!complete) throw new Error('打包失败，请分批导出')
      return new Blob(chunks, { type: 'application/zip' })
    },
  }
}

function backendLabel(backend: PrecisionBackend) {
  if (backend.kind === 'webgpu') return 'WebGPU · ' + tr('16F 纹理与精度补偿')
  const reasons: Record<string, string> = {
    disabled: '已关闭硬件加速',
    software: '仅有软件适配器',
    limits: '显卡资源或能力不足',
    effects: '由 CPU 处理所选效果',
    device: 'WebGPU 任务中断',
  }
  return 'CPU FP32 · ' + tr(reasons[backend.reason] ?? 'WebGPU 不可用')
}

function download(blob: Blob, name: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = name
  document.body.appendChild(link)
  try {
    link.click()
  } finally {
    link.remove()
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
  }
}

export default function ExportDialog({
  items: selection,
  outputFit,
  presets,
  accelerated,
  foreground = false,
  activeId,
  projectId,
  projectName,
  open,
  onTask,
  onMinimize,
  render,
  onClose,
  onExported,
  onModels: openModels,
  previewSource,
}: Props) {
  const [source] = useState(() => captureExport(projectId, projectName, selection))
  const [options] = useState(() => ({ presets, accelerated }))
  const [look, setLook] = useState<ExportLook>()
  const [needed, setNeeded] = useState<ModelId[]>()
  const onModels = look ? (id: ModelId) => setNeeded([id]) : openModels
  const recipe = look && prepareLook(look, options.accelerated)
  const items = useMemo(() => source.photos.map((p) => exportFrame(p, look)), [source, look])
  const [written, setWritten] = useState(new Map<string, Receipt>())
  // A successful large frame must not block a 2× retry of a smaller one.
  const remaining = useMemo(() => (written.size ? items.filter((p) => !written.has(p.id)) : items), [items, written])
  const { state } = useModels()
  const capable = remaining.every((item) => supportsDetail(item.width, item.height))
  const target = method('upscale')
  const model =
    target === 'quick' ||
    (target === 'bicubic' && state.quick?.state === 'ready' && state.detail?.state !== 'ready')
      ? 'quick'
      : 'detail'
  const ready = state[model]?.state === 'ready'
  const configured = desktop ? remaining.filter((p) => !!exportDetail(p, look)) : []
  const noiseMissing = items.filter(
    (p) =>
      p.edit.develop?.neural &&
      exportNeural(p, look) === (p.edit.develop.model ?? 'denoise') &&
      state[p.edit.develop.model ?? 'denoise']?.state !== 'ready',
  )
  const zoneReady = state.segment?.state === 'ready'
  const usable = configured.every((p) => {
    const detail = exportDetail(p, look)!
    return (
      (detail.model === 'bicubic' || state[detail.model ?? 'detail']?.state === 'ready') &&
      supportsDetail(p.width, p.height) &&
      (!detail.regions || zoneReady)
    )
  })
  const [library, setLibrary] = useState(loadExports)
  const [requestedSize, setSize] = useState<OutputSize>(configured.length ? 'saved' : 'full')
  const [explicitSize, setExplicitSize] = useState(false)
  const sizeMode = lookSize(requestedSize, explicitSize, !!configured.length && usable, look)
  // Keep existing plan values while presenting a single 2× size option.
  const [lastDouble, rememberDouble] = useState<'classic' | 'detail'>()
  function changeSize(choice: OutputSize | 'double') {
    const preferredSize = lastDouble ?? (target === 'bicubic' ? 'classic' : 'detail')
    const size = choice === 'double' ? (ready ? preferredSize : 'classic') : choice
    if (size === 'classic' || size === 'detail') rememberDouble(size)
    setExplicitSize(true)
    setSize(size)
  }
  const enhance = sizeMode === 'detail'
  const enlarge = enhance || sizeMode === 'classic'
  const resize = sizeMode === 'edge'
  const savedSize = sizeMode === 'saved'
  const initial = configured.find((p) => p.edit.detail?.model !== 'bicubic')?.edit.detail ?? detailFor(model)
  const [strength, setStrength] = useState(initial.strength)
  const [zoned, setZoned] = useState(!!initial.regions && zoneReady)
  const [areas, setAreas] = useState(initial.regions ?? defaultRegions)
  const regions = zoned ? areas : undefined
  const [review, setReview] = useState<HTMLCanvasElement>()
  const [loadingReview, setPreparing] = useState(false)
  const [encoder] = useState(() => new OutputEncoder(prepareOutput, desktop ? revisionOf : undefined))
  const trial = useRef<AbortController | null>(null)
  const reviewTask = useRef<AbortController | null>(null)
  const [trialStage, setTrialStage] = useState('')
  const [proof, setProof] = useState<Trial>()
  const preparing = loadingReview || !!trialStage
  const [networkProgress, networkStage] = useState('')
  const [ratio, setRatio] = useState(0)
  const dialog = useRef<HTMLDialogElement>(null)
  const job = useRef<AbortController | null>(null)
  const ahead = useRef<ReturnType<typeof exportReadAhead> | undefined>(undefined)
  const busy = useRef(foreground)
  useEffect(() => {
    busy.current = foreground
    ahead.current?.cancel()
  }, [activeId, projectId, foreground])
  const [index, setIndex] = useState(0)
  const transparent = items.some((item) => keepsAlpha(item, look))
  const [selectedFormat, setFormat] = useState<OutputFormat>('image/jpeg')
  const [highDepth, setHighDepth] = useState(false)
  const precision = highDepth ? true : undefined
  const format = transparent ? 'image/png' : selectedFormat
  const [quality, setQuality] = useState(95)
  const [limit, setLimit] = useState<LimitInput>(noLimit)
  const limited = format === 'image/jpeg' && limit.enabled
  const trialName = tr(limited ? '试算' : '预览')
  const jpegLimit = limited ? readLimit({ value: Number(limit.value), unit: limit.unit }) : undefined
  const validLimit = !limited || !!jpegLimit
  const [edge, setEdge] = useState('2048')
  const [custom, setCustom] = useState(false)
  const [suffix, setSuffix] = useState('_精修')
  const [base, setBase] = useState('ImageStride')
  const [first, setFirst] = useState('1')
  const [digits, setDigits] = useState(3)
  const [progress, setProgress] = useState<Progress | null>(null)
  const [stopping, setStopping] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [failed, setFailed] = useState<string[]>([])
  const [done, setDone] = useState(false)
  const [folder, setFolder] = useState('')
  const [picking, setPicking] = useState(false)
  const [paused, setPaused] = useState(false)
  const [issues, setIssues] = useState(new Map<string, string>())
  const [adjusting, setAdjusting] = useState(false)
  const tracking = !!desktop && (!!progress || done || !!failed.length)
  const listing = tracking && !adjusting
  const count = items.length
  const sequence = Number(first)
  const validSequence =
    !custom || count < 2 || (Number.isInteger(sequence) && sequence >= 1 && sequence <= 999999)
  const naming = useMemo<Naming>(
    () =>
      custom
        ? { kind: 'base', text: base, start: validSequence ? sequence : 1, digits }
        : { kind: 'suffix', text: suffix },
    [custom, base, sequence, digits, suffix, validSequence],
  )
  const files = useMemo(() => planFiles(items, naming, format), [items, naming, format])
  const renamed = useMemo(
    () => files.filter((f, i) => f.numbered || (written.get(items[i].id)?.name ?? f.name) !== f.name).length,
    [files, written, items],
  )
  const current = Math.min(index, count - 1)
  const pageSize = 4
  const offset = current - (current % pageSize)
  const photo = items[current]
  const thumbnail = useMemo(
    () => (photo && look ? withPreset(photo.edit, look.preset, look.protect) : photo?.edit),
    [photo, look],
  )
  const receipt = written.get(photo?.id)
  const filename = receipt?.name ?? files[current]?.name
  const maxEdge = resize ? Number(edge) : 0
  const validEdge = !resize || (Number.isInteger(maxEdge) && maxEdge >= 1 && maxEdge <= 65535)
  const precisionError = !precision ? undefined
    : transparent ? '含透明区域，请在高级输出中关闭高精度处理'
    : enlarge || savedSize ? '高精度处理仅支持原尺寸和限制长边，请切换输出尺寸'
    : undefined
  const validSize = !precisionError && (!enlarge || (capable && (!enhance || (ready && (!zoned || zoneReady)))))
  const settings =
    validEdge && validSequence && validLimit && validSize
      ? settingsForExport({
          format,
          precision,
          quality,
          jpegLimit,
          size: sizeMode,
          edge: maxEdge,
          strength,
          regions,
          naming,
        })
      : undefined
  const valid = !!settings

  function updateLibrary(next: ExportLibrary) {
    if (!writeExports(next)) return false
    setLibrary(next)
    return true
  }
  function applySettings(value: ExportSettings) {
    setFormat(value.format)
    setHighDepth(!!value.precision)
    setQuality(value.quality)
    setLimit(
      value.jpegLimit && !transparent
        ? { enabled: true, unit: value.jpegLimit.unit, value: String(value.jpegLimit.value) }
        : noLimit,
    )
    changeSize(value.size)
    if (value.edge) setEdge(String(value.edge))
    if (value.size === 'detail') {
      setStrength(value.strength ?? initial.strength)
      setZoned(!!value.regions)
      setAreas(value.regions ?? defaultRegions)
    }
    setCustom(value.naming.kind === 'base')
    if (value.naming.kind === 'base') {
      setBase(value.naming.text)
      setFirst(String(value.naming.start))
      setDigits(value.naming.digits)
    } else setSuffix(value.naming.text)
  }
  const ai: DetailSettings = { model, strength, regions }
  const settingsFor = (p: Photo) => outputDetail(sizeMode, p, look, ai)
  const setting = settingsFor(photo)
  const usesLargeModel = (p: Photo) => {
    const detail = settingsFor(p)
    return Boolean(exportNeural(p, look) || (detail && detail.model !== 'bicubic'))
  }
  const intensive = !done && items.some((p) => !written.has(p.id) && usesLargeModel(p))
  const intensiveHint = intensive ? '包含 AI 降噪或超清，原尺寸处理可能需要较长时间' : undefined
  const requestFor = (photo: Photo): OutputRequest => ({
    photo,
    route: precisionRoute(photo),
    detail: settingsFor(photo),
    maxEdge,
    format,
    precision,
    quality,
    jpegLimit,
    look: recipe,
  })
  const sample = source.photos[current]
  const currentProof =
    valid && sample && proof?.photo === sample && proof.key === outputKey(requestFor(sample))
      ? proof
      : undefined
  const outcome = receipt ?? currentProof?.file
  const automatic = !precision && sample && precisionRoute(sample) === 'auto'
  const fileBytes = receipt?.bytes ?? currentProof?.file?.blob.size
  const fileQuality = receipt?.quality ?? currentProof?.file?.quality
  // Only retain the id in a long-running batch. The encoder releases the proof
  // blob as soon as the inspected file is consumed.
  const previewedId = currentProof?.file ? currentProof.photo.id : undefined

  useEffect(() => {
    const node = dialog.current
    if (open) node?.showModal()
    return () => node?.close()
  }, [open])
  // Hiding the modal keeps the batch alive. Only a real unmount aborts it.
  useEffect(() => {
    return () => {
      job.current?.abort()
      job.current = null
      trial.current?.abort()
      trial.current = null
      reviewTask.current?.abort()
      encoder.clear()
    }
  }, [encoder])
  useEffect(() => {
    if (!open && !job.current) {
      encoder.clear()
      setProof(undefined)
    }
  }, [open, encoder])

  function closeOrCancel() {
    if (trial.current) {
      trial.current.abort()
      setTrialStage(tr('正在取消{0}…', trialName))
      return
    }
    if (!job.current) {
      onTask(null)
      onClose()
      return
    }
    job.current.abort()
    setStopping(true)
  }
  function dismiss() {
    if (tracking && !done && !trial.current) onMinimize()
    else closeOrCancel()
  }

  async function chooseFolder() {
    if (!desktop || picking || job.current) return
    setPicking(true)
    try {
      const path = await desktop.pickExportFolder()
      if (path) {
        setFolder(path)
        setError('')
      }
    } catch {
      setError(tr('无法读取文件夹，请重新选择'))
    } finally {
      setPicking(false)
    }
  }

  async function showFolder() {
    try {
      await desktop?.revealExport(folder)
      setError('')
    } catch {
      setError(tr('无法打开文件夹，请检查导出位置'))
    }
  }

  async function openReview() {
    if (preparing || job.current || !previewSource) return
    setPreparing(true)
    setError('')
    const controller = exportController()
    reviewTask.current = controller
    try {
      const prepared = await recipe?.prepare(sample, controller.signal, () => {})
      if (controller.signal.aborted && prepared?.decoded) prepared.decoded.width = prepared.decoded.height = 0
      controller.signal.throwIfAborted()
      const image = await previewSource(prepared?.photo ?? sample, prepared?.decoded, controller.signal)
      if (prepared?.warnings?.length) setError(tr('预设提示 · {0}', recipeWarnings(prepared.warnings)))
      if (dialog.current?.open) setReview(image)
      else image.width = image.height = 0
    } catch {
      setError(tr('读取预览失败，请检查原片和编辑设置'))
    } finally {
      reviewTask.current = null
      setPreparing(false)
    }
  }

  async function previewOutput() {
    if (preparing || trial.current || job.current || !valid || !sample || receipt || done || picking) return
    const controller = exportController()
    const { signal } = controller
    trial.current = controller
    const request = requestFor(sample)
    const meta = { photo: sample, key: outputKey(request) }
    setProof(undefined)
    setTrialStage('正在渲染本张…')
    try {
      const file = await encoder.prepare(
        request,
        render,
        signal,
        (text) => {
          if (!signal.aborted) setTrialStage(text)
        },
        true,
      )
      if (!signal.aborted) setProof({ ...meta, file })
    } catch (err) {
      if (!signal.aborted) {
        desktop?.diagnosticEvent?.('export.failed', { failed: 1 })
        setProof({ ...meta, error: err instanceof Error ? err.message : tr('{0}失败', trialName) })
      }
    } finally {
      if (trial.current === controller) {
        trial.current = null
        if (signal.aborted) encoder.clear()
        setTrialStage('')
      }
    }
  }

  async function start(background = false) {
    if (preparing || trial.current || job.current || !valid || picking || (desktop && !folder)) return
    const batch = pendingPhotos(source.photos, written, failed).map(({ photo, index }) => ({
      ...requestFor(photo),
      name: files[index].name,
    }))
    if (!batch.length) return
    const started = performance.now()
    desktop?.diagnosticEvent?.('export.start', { count: batch.length })
    setProof(undefined)
    const controller = exportController()
    const { signal } = controller
    job.current = controller
    setError('')
    setMessage('')
    setPaused(false)
    setAdjusting(false)
    const saved = new Map(written)
    let incomplete = [...saved.values()].filter((record) => record.warnings?.length).length
    let fallbacks = [...saved.values()].filter((record) => record.fallback).length
    const previousFallbacks = fallbacks
    const errors = new Map<string, string>()
    let lastRefresh = 0
    let lastPercent = -1
    function publish(kind: ExportTask['kind'], fraction = 0) {
      if (!desktop || job.current !== controller) return
      const percent =
        kind === 'done'
          ? 100
          : Math.min(99, Math.floor(((saved.size + errors.size + fraction) * 100) / count))
      if (kind === 'running' && lastPercent === percent) return
      lastPercent = percent
      onTask({
        projectId: source.projectId,
        photoIds: source.photoIds,
        kind,
        total: count,
        finished: saved.size,
        failed: errors.size,
        percent,
        ...(incomplete ? { incomplete } : {}),
        ...(fallbacks ? { fallbacks } : {}),
      })
    }
    function advance(fraction: number) {
      setRatio(fraction)
      publish('running', fraction)
    }
    function refresh(force = false) {
      if (!desktop || job.current !== controller) return
      const now = performance.now()
      if (!force && now - lastRefresh < 180) return
      lastRefresh = now
      setWritten(new Map(saved))
      setIssues(new Map(errors))
    }
    setIssues(new Map())
    publish('running')
    if (desktop && batch.length > 1) {
      networkStage('')
      setRatio(0)
      setProgress({ id: '', done: written.size, total: count, name: tr('正在读取原片…') })
    }
    if (background && desktop) onMinimize()
    try {
      const zip = !desktop && batch.length > 1 ? archive() : null
      let single: Blob | undefined
      if (zip && batch.length >= 65535) throw new Error('照片过多，请分批导出')
      if (desktop?.prepareExport && monitor && batch.length > 1)
        ahead.current = exportReadAhead(desktop.prepareExport, monitor, signal)
      const queue = await exportQueue(batch, encoder, signal, desktop ? {
        cachedExportRaws: desktop.cachedExportRaws, resident: exportResidentRevision, revision: revisionOf,
      } : undefined)
      // Only one proof can move ahead in the browser. Keep its Blob until
      // the original ZIP position, streaming all other files as before.
      const moved = zip ? batch.indexOf(queue[0]) : 0
      let deferred: Blob | undefined
      for (const [position, request] of queue.entries()) {
        const { photo: entry, name, detail } = request
        if (signal.aborted) break
        const { id } = entry
        advance(0)
        refresh()
        networkStage('')
        setProgress({
          id,
          done: saved.size + errors.size,
          total: count,
          name,
          detail: !!detail,
        })
        await new Promise((resolve) => setTimeout(resolve, 0))
        if (signal.aborted) break
        let blob: Blob | undefined
        const display = !background && count === 1 ? outputFit?.begin(request, signal) : undefined
        try {
          // A cached size trial can outlive its removable drive. Never export
          // a missing original from a previously encoded preview.
          if (entry.sample === undefined && desktop?.originalAvailable && !(await desktop.originalAvailable(id, true)))
            throw Error(tr('原片缺失'))
          ahead.current?.claim()
          const file = await encoder.prepare(request, render, signal, (stage, ratio) => {
            advance(ratio)
            networkStage(tr(stage) + ' · ')
          }, false, display?.inspect)
          ahead.current?.consumed()
          if (signal.aborted) break
          blob = file.blob
          let actual = name
          if (desktop) {
            networkStage(tr('正在写入 · '))
            // A write already in flight must finish and count towards the saved photos.
            const writing = writeBlob(desktop, folder, name, blob, signal)
            const next = queue[position + 1]
            if (next && ahead.current && !busy.current && !encoder.hasTrial(next.photo)) {
              try { ahead.current.prepare(next, blob.size) } catch { ahead.current.cancel() }
            }
            actual = await writing
          }
          if (file.warnings?.length) incomplete++
          if (file.fallback) fallbacks++
          saved.set(id, {
            name: actual,
            folder,
            width: file.width,
            height: file.height,
            bytes: file.quality || look || previewedId === id || file.backend || file.fallback ? blob.size : undefined,
            quality: file.quality,
            warnings: file.warnings,
            backend: file.backend,
            fallback: file.fallback,
            format: request.format,
          })
        } catch (err) {
          // Once writing starts the slot belongs to the next photo.
          if (!blob) ahead.current?.cancel()
          if (signal.aborted) break
          blob = undefined
          const reason = err instanceof Error ? err.message : '处理失败'
          errors.set(id, reason.replace(/^Error invoking remote method .*?: Error: /, ''))
        } finally {
          void display?.complete(saved.has(id)).catch(() => {})
        }
        if (zip) {
          try {
            if (position === 0 && moved) deferred = blob
            else if (blob) await zip.add(name, blob, signal)
            if (position === moved && deferred) {
              await zip.add(queue[0].name, deferred, signal)
              deferred = undefined
            }
          } catch (err) {
            if (signal.aborted) break
            throw err
          }
        } else if (!desktop) single = blob
      }
      if (job.current !== controller) return
      refresh(true)
      if (signal.aborted && !desktop) {
        setMessage(tr('导出已取消'))
        return
      }
      const success = batch.filter(({ photo }) => saved.has(photo.id)).map(({ photo }) => photo)
      const skipped = batch.filter(({ photo }) => errors.has(photo.id)).map(({ photo }) => photo.id)
      if (success.length) {
        if (zip) download(zip.finish(), 'ImageStride_' + success.length + '张.zip')
        else if (single) download(single, batch[0].name)
        // The browser can only confirm a download was initiated. Keep the same
        // per-file rendering details available after the proof blob is released.
        if (!desktop) setWritten(saved)
        // A temporary look is not the library's current edit. Keep existing
        // export badges intact without claiming this variant is that version.
        if (!look) await onExported(source.projectId, success)
      }
      if (signal.aborted && success.length < batch.length) {
        const remaining = batch.filter(({ photo }) => !saved.has(photo.id))
        setFailed(remaining.map(({ photo }) => photo.id))
        setPaused(true)
        setMessage(tr('已取消，已导出 {0} 张，剩余 {1} 张', saved.size, remaining.length))
        publish('paused')
        return
      }
      setFailed(skipped)
      if (skipped.length) {
        const summary = desktop
          ? tr('已导出 {0} 张，', saved.size)
          : success.length
            ? tr('{0} 张已发起下载，', success.length)
            : ''
        const first = batch.find(({ photo }) => photo.id === skipped[0])!
        setError(
          tr('{0}{1} 张失败{2}', summary, skipped.length, desktop ? '' : tr('。{0} · {1}', first.name, tr(errors.get(skipped[0])))),
        )
        publish('failed')
      } else {
        setDone(true)
        const kept = updateLibrary({ ...library, last: settings })
        const result = desktop ? tr('已导出 {0} 张照片', saved.size) : tr('已发起下载，请在浏览器下载列表中查看')
        const note = (incomplete ? tr(' · {0} 张有预设提示', incomplete) : '') +
          (fallbacks ? tr(' · {0} 张已切换为普通导出', fallbacks) : '')
        setMessage(result + note + (kept ? '' : tr(' · 本机未能记住此次参数')))
        publish('done')
      }
    } catch (err) {
      const reason = err instanceof Error ? err.message : '无法导出，请重试'
      setError(reason)
      if (desktop) {
        for (const { photo } of batch) {
          if (!saved.has(photo.id)) errors.set(photo.id, reason)
        }
        setFailed([...errors.keys()])
        refresh(true)
        publish('failed')
      }
    } finally {
      ahead.current?.close()
      ahead.current = undefined
      desktop?.diagnosticEvent?.(errors.size ? 'export.failed' : 'export.done', {
        count: saved.size - written.size, failed: errors.size, cancelled: signal.aborted, ms: performance.now() - started,
        format: format.slice(6), fallback: fallbacks > previousFallbacks,
      })
      if (job.current === controller) {
        encoder.clear()
        job.current = null
        setProgress(null)
        setStopping(false)
      }
    }
  }

  if (!photo || !open) return null
  const blocked = !valid || preparing || picking || (!!desktop && !folder)
  const dimensions = receipt ?? currentProof?.file ?? outputDimensions(photo, validEdge ? maxEdge : 0, setting)
  return (
    <dialog
      ref={dialog}
      className="ex-dialog"
      aria-label={tr('导出照片')}
      onKeyDown={(e) => e.stopPropagation()}
      onKeyUp={(e) => e.stopPropagation()}
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return
        e.preventDefault()
        dismiss()
      }}
    >
      <header className="ex-header">
        <strong>{tracking ? tr('导出列表') : tr('导出照片')}</strong>
        <span className="ex-summary" title={source.projectName + (look ? ' · ' + presetTitle(look.preset) : '')}>
          {tracking ? tr('{0} · {1} 张', source.projectName, count) : tr('已选 {0} 张', count)}
          {look && <span className="ex-look-name"> · {presetTitle(look.preset)}</span>}
        </span>
        {tracking && !progress && !done && !trialStage && (
          <button
            className="ex-edit"
            onClick={() => {
              if (!adjusting)
                setIndex(
                  Math.max(
                    0,
                    items.findIndex((item) => !written.has(item.id)),
                  ),
                )
              setAdjusting(!adjusting)
            }}
          >
            {adjusting ? tr('返回列表') : tr('调整剩余项')}
          </button>
        )}
        <button
          type="button"
          className="ex-close"
          aria-label={
            trialStage
              ? tr('停止{0}', trialName)
              : tracking && !done
                ? tr('收起导出列表')
                : progress
                  ? tr('取消导出')
                  : tr('关闭')
          }
          onClick={dismiss}
        >
          {tracking && !done && !trialStage ? <span>—</span> : <X size={17} />}
        </button>
      </header>
      {!listing && (
        <ExportPicker
          library={library}
          settings={settings}
          update={updateLibrary}
          apply={applySettings}
          transparent={transparent}
          blocked={preparing || !!progress || done}
          options={{
            configured: configured.length > 0 && usable,
            capable: !!desktop && capable,
            ready,
            zoneReady,
          }}
        />
      )}
      {desktop && (
        <div className="ex-destination">
          <span>{tr('导出位置')}</span>
          <div title={folder}>{folder || tr('请选择本地文件夹')}</div>
          <button
            type="button"
            onClick={done ? showFolder : chooseFolder}
            disabled={picking || !!progress || preparing}
          >
            <FolderOpen size={15} />
            {tr(done ? '打开文件夹' : folder ? '更改文件夹' : '选择文件夹')}
          </button>
        </div>
      )}
      <div className="ex-body">
        <section className="ex-preview" aria-label={tr('导出预览')}>
          <div
            className="ex-image"
            aria-label={photo.name}
            style={
              keepsAlpha(photo, look)
                ? { background: 'repeating-conic-gradient(#393a3c 0% 25%, #2b2c30 0% 50%) 50% / 16px 16px' }
                : undefined
            }
          >
            <Thumbnail thumb={photo.thumb} edit={thumbnail} gallery />
            {currentProof?.file ? (
              <>
                <EncodedThumbnail file={currentProof.file} />
                <OutputProof
                  key={currentProof.key}
                  file={currentProof.file}
                  name={filename}
                  quality={quality}
                  look={look && presetTitle(look.preset)}
                  disabled={preparing || !!progress || picking || done || !!receipt}
                />
              </>
            ) : !listing && !receipt && !done ? (
              <small className="ex-look-thumb">{tr('缩略图仅供构图与调色参考')}</small>
            ) : null}
          </div>
          {!listing && count > 1 && (
            <div className="ex-step">
              <button
                aria-label={tr('上一张')}
                disabled={preparing || current === 0}
                onClick={() => setIndex(current - 1)}
              >
                <ChevronLeft size={15} />
              </button>
              {current + 1} / {count}
              <button
                aria-label={tr('下一张')}
                disabled={preparing || current + 1 === count}
                onClick={() => setIndex(current + 1)}
              >
                <ChevronRight size={15} />
              </button>
            </div>
          )}
          <div className="ex-filename" title={filename}>
            {filename}
          </div>
          <span>
            {dimensions.width} × {dimensions.height} px
          </span>
          {!listing && !currentProof?.file && photo.cropNote && (
            <small role="status" className="ex-look-warning">
              {tr(photo.cropNote)}
            </small>
          )}
          {!limited && !listing && !receipt && !done && !currentProof?.file && (
            <button
              className={usesLargeModel(photo) ? 'ex-look-try is-intensive' : 'ex-look-try'}
              disabled={!valid || preparing || !!progress || picking}
              onClick={previewOutput}
              title={tr('按当前输出设置渲染本张，不写入文件')}
            >
              {tr('预览本张')}
            </button>
          )}
          {fileBytes !== undefined && (
            <small className="ex-proof" title={tr('{0} 字节', fileBytes)} aria-live="polite">
              {receipt ? tr(desktop ? '已写入' : '已发起下载') : trialName} {fileSize(fileBytes)}
              {fileQuality !== undefined && tr(' · 质量 {0}%', fileQuality)}
            </small>
          )}
          {outcome?.backend && (
            <small role="status" className="ex-precision-status">
              {backendLabel(outcome.backend)} · {tr((receipt?.format ?? format) === 'image/jpeg' ? '8 位 sRGB' : '16 位 sRGB')}
              {outcome.backend.byteAssets && ' · ' + tr('含 8 位局部素材或修饰图')}
            </small>
          )}
          {outcome?.fallback && (
            <small role="status" className="ex-precision-status ex-fallback">
              {tr('已切换为普通导出 · 8 位 · {0}', tr(outcome.fallback))}
            </small>
          )}
          {currentProof?.error && (
            <small role="alert" className="ex-proof">
              {tr(currentProof.error)}
            </small>
          )}
          {!!currentProof?.file?.warnings?.length && (
            <small role="status" className="ex-look-warning">
              {tr('预设提示 ·')} {recipeWarnings(currentProof.file.warnings)}
            </small>
          )}
          {listing && (
            <div className="ex-list ex-source" role="group" aria-label={tr('批量命名预览')}>
              <div>
                <strong>{tr('原文件')}</strong>
                {renamed > 0 && <small>{tr('{0} 张同名已编号', renamed)}</small>}
              </div>
              <span title={photo.name}>{photo.name}</span>
            </div>
          )}
          {!listing && count > 1 && (
            <div className="ex-list" role="group" aria-label={tr('批量命名预览')}>
              <div>
                <strong>{tr(done ? '已导出文件' : '命名预览')}</strong>
                {renamed > 0 && <small>{tr('{0} 张同名已编号', renamed)}</small>}
                {count > pageSize && (
                  <>
                    <button
                      aria-label={tr('上一组文件名')}
                      disabled={preparing || !offset}
                      onClick={() => setIndex(offset - pageSize)}
                    >
                      <ChevronLeft size={15} />
                    </button>
                    <button
                      aria-label={tr('下一组文件名')}
                      disabled={preparing || offset + pageSize >= count}
                      onClick={() => setIndex(offset + pageSize)}
                    >
                      <ChevronRight size={15} />
                    </button>
                  </>
                )}
              </div>
              {files.slice(offset, offset + pageSize).map((file, position) => {
                const i = offset + position
                const item = items[i]
                const saved = written.get(item.id)
                const actual = saved?.name ?? file.name
                return (
                  <button
                    key={item.id}
                    disabled={preparing}
                    title={item.name + ' → ' + actual}
                    aria-current={i === current}
                    onClick={() => setIndex(i)}
                  >
                    <span>{i + 1}</span>
                    <span>{actual}</span>
                    {saved?.fallback
                      ? <TriangleAlert size={13} className="ex-fallback" aria-label={tr('精度回退')} />
                      : saved && <Check size={13} aria-label={tr(desktop ? '已写入' : '已发起下载')} />}
                  </button>
                )
              })}
            </div>
          )}
        </section>
        {listing && (
          <ExportTaskView
            items={items}
            files={files}
            written={written}
            errors={issues}
            running={progress?.id}
            current={current}
            onSelect={setIndex}
            folder={folder}
            look={look}
          />
        )}
        {!listing && (
          <fieldset className="ex-controls" disabled={preparing || !!progress || done}>
            {desktop && (
              <ExportLookPicker
                presets={options.presets}
                value={look}
                count={count}
                locked={tracking}
                savedSize={savedSize}
                onModels={setNeeded}
                onChange={(next) => {
                  encoder.clear()
                  setProof(undefined)
                  setError('')
                  setLook(next)
                }}
              />
            )}
            {transparent && (
              <small>
                {count > 1
                  ? tr('选中照片含透明区域，整批使用 PNG 保留透明度')
                  : tr('透明背景将使用 PNG 格式保留透明度')}
              </small>
            )}
            <div className="ex-field">
              <span>{tr('图片格式')}</span>
              <div className="ex-segment">
                <button
                  disabled={transparent}
                  title={transparent ? tr('包含透明背景，请使用 PNG') : undefined}
                  aria-pressed={format === 'image/jpeg'}
                  onClick={() => setFormat('image/jpeg')}
                >
                  JPEG
                </button>
                <button aria-pressed={format === 'image/png'} onClick={() => setFormat('image/png')}>
                  PNG
                </button>
                {precision && !transparent && (
                  <button aria-pressed={format === 'image/tiff'} onClick={() => setFormat('image/tiff')}>
                    TIFF
                  </button>
                )}
              </div>
            </div>
            <details className="ex-precision">
              <summary>
                {tr('高级输出')}
                {precision ? ' · ' + tr('高精度处理') : automatic ? ' · ' + tr('自动选择精度') : ''}
              </summary>
              <label>
                <input
                  type="checkbox"
                  checked={!!precision}
                  disabled={transparent && !highDepth}
                  onChange={(e) => {
                    setHighDepth(e.target.checked)
                    if (!e.target.checked && selectedFormat === 'image/tiff') setFormat('image/png')
                  }}
                />
                {tr('高精度处理')} · {tr('不允许回退')}
              </label>
              {automatic && !transparent && <small>{tr('遇到不兼容的效果会改用 8 位导出。')}</small>}
              {precision && !transparent && (
                <small>
                  {tr('PNG、TIFF 16 位 · JPEG 8 位')}
                  {source.photos.some(photo => photo.raw) && ' · ' + tr('线性 RAW 不自动提亮')}
                </small>
              )}
            </details>
            <div className="ex-field">
              <span>{limited ? tr('质量上限') : tr('图片质量')}</span>
              {format === 'image/jpeg' ? (
                <div className="ex-quality">
                  <input
                    type="range"
                    min="1"
                    max="100"
                    value={quality}
                    aria-label={limited ? tr('质量上限') : tr('图片质量')}
                    onChange={(e) => setQuality(Number(e.target.value))}
                  />
                  <output>{quality}%</output>
                </div>
              ) : (
                <small>{precision && !transparent
                  ? format === 'image/tiff' ? tr('16 位 sRGB · 无压缩') : tr('16 位 sRGB · 无损压缩')
                  : tr('无损压缩 · 不限制文件大小')}</small>
              )}
            </div>
            {format === 'image/jpeg' && (
              <JpegLimitControls
                intensive={usesLargeModel(photo)}
                input={limit}
                change={setLimit}
                invalid={!validLimit}
                disabled={!valid || !!receipt}
                tested={!!currentProof?.file}
                preview={previewOutput}
              />
            )}
            <hr />
            <label className="ex-field">
              <span>{tr('输出尺寸')}</span>
              <select
                aria-label={tr('输出尺寸')}
                value={enlarge ? 'double' : sizeMode}
                onChange={(e) => changeSize(e.target.value as OutputSize | 'double')}
              >
                {configured.length > 0 && (
                  <option value="saved" disabled={!usable}>
                    {tr('按照片设置 · {0} 张放大 2 倍', configured.length)}
                  </option>
                )}
                <option value="full">{tr('原尺寸')}</option>
                <option value="edge">{tr('限制长边')}</option>
                {desktop && (
                  <option value="double" disabled={!capable}>
                    {tr('放大 2 倍')}
                  </option>
                )}
              </select>
            </label>
            {enlarge && (
              <div className="ex-field">
                <span>{tr('放大方式')}</span>
                <div className="ex-segment" role="group" aria-label={tr('放大方式')}>
                  <button
                    type="button"
                    aria-pressed={!enhance}
                    onClick={() => changeSize('classic')}
                    title={tr('双三次插值')}
                  >
                    {tr('经典放大')}
                  </button>
                  <button
                    type="button"
                    aria-pressed={enhance}
                    disabled={!ready && !onModels}
                    onClick={() =>
                      ready
                        ? changeSize('detail')
                        : onModels?.(preferred('upscale').selected.id === 'quick' ? 'quick' : 'detail')
                    }
                  >
                    {ready ? tr('AI 超清') : tr('安装 AI 超清')}
                  </button>
                </div>
              </div>
            )}
            {enhance && ready && (
              <div className="ex-field">
                <span>{tr('增强方式')}</span>
                <div className="ex-segment">
                  <button type="button" aria-pressed={!zoned} onClick={() => setZoned(false)}>
                    {tr('全图增强')}
                  </button>
                  <button
                    type="button"
                    aria-pressed={zoned}
                    onClick={() => (zoneReady ? setZoned(true) : onModels?.('segment'))}
                    title={zoneReady ? tr('分别调整面部、身体和背景') : tr('打开模型中心安装智能选区')}
                  >
                    {zoneReady ? tr('分区增强') : tr('安装智能选区')}
                  </button>
                </div>
              </div>
            )}
            {savedSize ? (
              <div className="ex-field">
                <span>{tr('当前照片')}</span>
                <small>
                  {!setting
                    ? tr('保留原尺寸')
                    : setting.model === 'bicubic'
                      ? tr('经典放大 · 2 倍')
                      : setting.regions
                        ? tr('人脸 {0} · 身体 {1} · 背景 {2}', setting.regions.face, setting.regions.body, setting.regions.background)
                        : tr('全图增强 {0}%', setting.strength)}
                </small>
              </div>
            ) : enhance && ready && zoned ? (
              <div className="ex-areas">
                {(
                  [
                    ['face', '面部皮肤'],
                    ['body', '身体与头发'],
                    ['background', '背景'],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className="ex-field">
                    <span>{tr(label)}</span>
                    <div className="ex-quality">
                      <input
                        aria-label={tr('{0}超清强度', tr(label))}
                        type="range"
                        min={0}
                        max={100}
                        value={areas[key]}
                        onChange={(e) => setAreas({ ...areas, [key]: +e.target.value })}
                      />
                      <output>{areas[key]}%</output>
                    </div>
                  </label>
                ))}
              </div>
            ) : (enhance && ready) || resize ? (
              <div className="ex-field">
                <span>{enhance ? tr('超清强度') : tr('长边')}</span>
                {enhance ? (
                  <div className="ex-quality">
                    <input
                      aria-label={tr('超清强度')}
                      type="range"
                      min={0}
                      max={100}
                      value={strength}
                      onChange={(e) => setStrength(+e.target.value)}
                    />
                    <output>{strength}%</output>
                  </div>
                ) : (
                  <div className="ex-edge">
                    <input
                      aria-label={tr('长边像素')}
                      type="number"
                      min="1"
                      max="65535"
                      value={edge}
                      aria-invalid={!validEdge}
                      onChange={(e) => setEdge(e.target.value)}
                    />
                    <small>{tr('px · 不放大')}</small>
                  </div>
                )}
              </div>
            ) : null}
            {desktop && !capable && (
              <small>{tr('统一放大要求每张照片裁剪后不超过 838 万像素，长边不超过 5120 像素。')}</small>
            )}
            {desktop && noiseMissing.length > 0 && onModels && (
              <button
                type="button"
                className="ex-models"
                onClick={() => onModels(noiseMissing[0].edit.develop?.model ?? 'denoise')}
              >
                {tr('{0} 张照片缺少原降噪模型，点击补装', noiseMissing.length)}
              </button>
            )}
            {configured.length > 0 && !usable && !enlarge && (
              <small className="ex-warning">
                {tr('有照片的超清设置暂不可用，请检查模型与裁剪尺寸。可选择原尺寸导出。')}
              </small>
            )}
            {setting && setting.model !== 'bicubic' && validSize && previewSource && !receipt && (
              <button
                className="ex-review is-intensive"
                onClick={openReview}
                title={tr('调用 AI 超清模型预览局部')}
              >
                {preparing ? tr('正在读取原图…') : tr('预览细节')}
              </button>
            )}
            <hr />
            <label className="ex-field">
              <span>{tr('文件命名')}</span>
              <select
                value={custom ? 'base' : 'suffix'}
                onChange={(e) => setCustom(e.target.value === 'base')}
              >
                <option value="suffix">{tr('原文件名 + 后缀')}</option>
                <option value="base">{count > 1 ? tr('自定义名称 + 序号') : tr('自定义名称')}</option>
              </select>
            </label>
            <label className="ex-field">
              <span>{custom ? tr('名称') : tr('后缀')}</span>
              <input
                type="text"
                maxLength={48}
                value={custom ? base : suffix}
                placeholder={custom ? 'ImageStride' : tr('可留空')}
                onChange={(e) => (custom ? setBase(e.target.value) : setSuffix(e.target.value))}
              />
            </label>
            {custom && count > 1 && (
              <div className="ex-field">
                <span>{tr('起始序号')}</span>
                <div className="ex-sequence">
                  <input
                    type="number"
                    min="1"
                    max="999999"
                    value={first}
                    aria-label={tr('起始序号')}
                    aria-invalid={!validSequence}
                    onChange={(e) => setFirst(e.target.value)}
                  />
                  <select aria-label={tr('序号位数')} value={digits} onChange={(e) => setDigits(+e.target.value)}>
                    {[1, 2, 3, 4, 5, 6].map((n) => (
                      <option key={n} value={n}>
                        {n === 1 ? tr('不补零') : tr('{0} 位数', n)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}
          </fieldset>
        )}
      </div>
      <footer className="ex-footer">
        <div className="ex-status" role="status">
          {trialStage ? (
            <span>{tr(trialStage)}</span>
          ) : progress ? (
            <div className="ex-progress">
              <div>
                {stopping
                  ? tr('正在取消…')
                  : progress.done + 1 + ' / ' + progress.total + '　' + (networkProgress || (progress.detail ? tr('超清 {0}%', Math.round(ratio * 100)) + ' · ' : '')) + progress.name}
              </div>
              <progress value={progress.done + ratio} max={progress.total} />
            </div>
          ) : !valid || error ? (
            <span className="ex-warning">
              <TriangleAlert size={15} />
              {!validLimit
                ? tr('请填写有效的文件大小，至少为 1 字节')
                : !validEdge
                  ? tr('长边须为 1 至 65535 的整数')
                  : !validSequence
                    ? tr('起始序号须为 1 至 999999 的整数')
                    : precisionError ? tr(precisionError)
                    : !validSize
                      ? capable
                        ? tr('超清模型不可用，请检查模型或选择经典放大')
                        : tr('当前裁剪不支持放大，请更换输出尺寸')
                      : tr(error)}
            </span>
          ) : (
            <span>
              {done ? <Check size={15} /> : <Download size={15} />}
              {tr(message) ||
                (desktop
                  ? tr('同名文件自动编号，保留已有文件')
                  : count > 1
                    ? tr('打包为 ZIP，下载到本机')
                    : tr('通过浏览器下载到本机'))}
            </span>
          )}
        </div>
        {!done && (
          <button className="ex-secondary" disabled={stopping} onClick={closeOrCancel}>
            {trialStage ? tr('取消{0}', trialName) : progress ? tr('取消导出') : tracking ? tr('结束任务') : tr('取消')}
          </button>
        )}
        {desktop && !tracking && (
          <button
            className={intensive ? 'ex-secondary is-intensive' : 'ex-secondary'}
            title={tr(intensiveHint)}
            disabled={blocked}
            onClick={() => start(true)}
          >
            {tr('后台导出')}
          </button>
        )}
        {tracking && !done && !trialStage && (
          <button className={progress ? 'ex-primary' : 'ex-secondary'} onClick={onMinimize}>
            {tr('继续编辑')}
          </button>
        )}
        {!progress && (
          <button
            className={intensive ? 'ex-primary is-intensive' : 'ex-primary'}
            title={tr(intensiveHint)}
            disabled={!done && blocked}
            onClick={done ? closeOrCancel : () => start()}
          >
            {done
              ? tr('完成')
              : paused
                ? tr('继续导出 {0} 张', failed.length)
                : failed.length
                  ? tr('重试失败项')
                  : tr('导出 {0} 张', count)}
          </button>
        )}
      </footer>
      {needed &&
        createPortal(
          <ModelCenter
            suggested={needed}
            gpu={options.accelerated}
            photo={sample}
            close={() => setNeeded(undefined)}
          />,
          document.body,
        )}
      {review && setting && (
        <DetailReview
          image={review}
          onClose={() => setReview(undefined)}
          run={(source, signal, area) =>
            upscale(source, { ...setting, signal, preview: { source: review, area } })
          }
        />
      )}
    </dialog>
  )
}
