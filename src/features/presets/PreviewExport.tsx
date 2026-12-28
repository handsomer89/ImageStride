import { presetTitle } from './display'
import { tr } from '../../i18n/index'
import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, FileDown, ImagePlus, RotateCcw } from 'lucide-react'
import type { Photo, Preset } from '../../core/model'
import { validPreview } from '../../core/presets/preview'
import { dragCrop, full } from '../editor/canvas/crop'
import CropFrame from '../editor/canvas/CropFrame'
import { useCrop, type CropSession } from '../editor/canvas/useCrop'
import { Dialog } from './PresetDialog'
import { useKeywordEditor } from './KeywordEditor'
import { PreviewPair } from './PreviewPair'
import { encodePreview, fileFrame, photoFrames, type PreviewFrames } from './previewImage'
import './previewExport.css'

export type { PreviewFrames }
type Props = {
  preset: Preset
  folder?: string
  photo?: Photo
  frames?: PreviewFrames
  close: () => void
  save: (preset: Preset) => void
  confirmLabel?: string
}
type Source = 'original' | 'photo' | 'files' | 'none'
type Encoded = Partial<ReturnType<typeof encodePreview>> & { error?: string }
const initial = { x: 0.18, y: 0.18, w: 0.64, h: 0.64 }
const reason = (error: unknown) => (error instanceof Error ? error.message : '无法生成预览图。')

function useFileFrame(label: string) {
  const input = useRef<HTMLInputElement>(null)
  const [file, choose] = useState<File>()
  const [result, done] = useState<{ image?: HTMLCanvasElement; error?: string }>()
  useEffect(() => {
    if (!file) return
    let live = true
    fileFrame(file).then(
      (image) => live && done({ image }),
      (error) => live && done({ error: reason(error) }),
    )
    return () => {
      live = false
    }
  }, [file])
  return {
    ...result,
    input: (
      <div>
        <input
          type="file"
          ref={input}
          accept="image/jpeg,image/png,image/webp"
          hidden
          aria-label={tr('{0}图片', tr(label))}
          onChange={(e) => {
            const next = e.target.files?.[0]
            e.target.value = ''
            if (!next) return
            done(undefined)
            choose(next)
          }}
        />
        <button onClick={() => input.current?.click()}>
          <ImagePlus size={14} />
          {tr(label)}
          <span>{file ? (result ? file.name : tr('读取中…')) : tr('选择图片')}</span>
        </button>
      </div>
    ),
  }
}

function CropArea({ frame, session }: { frame: HTMLCanvasElement; session: CropSession }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [size, measure] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const image = ref.current!
    const scale = Math.min(1, 720 / Math.max(frame.width, frame.height))
    image.width = Math.max(1, Math.round(frame.width * scale))
    image.height = Math.max(1, Math.round(frame.height * scale))
    image.getContext('2d')!.drawImage(frame, 0, 0, image.width, image.height)
    const observer = new ResizeObserver(([{ contentRect }]) => {
      measure({ w: contentRect.width, h: contentRect.height })
    })
    observer.observe(image)
    return () => observer.disconnect()
  }, [frame])
  return (
    <div
      className="lb-preview-crop"
      title={tr('拖动选框或边角调整范围。方向键移动，Alt + 方向键调整大小。')}
      onKeyDown={(e) => {
        if (e.altKey && e.key.startsWith('Arrow')) {
          e.preventDefault()
          const step = e.shiftKey ? 10 : 1
          const x = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
          const y = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
          const delta = { x: x / session.photo.w, y: y / session.photo.h }
          session.update(dragCrop(session.box, 'se', delta, 0, size, session.photo))
        } else if (e.key.toLowerCase() === 'r') session.update(initial)
        else session.keyDown(e)
      }}
    >
      <div>
        <canvas ref={ref} />
        {!!size.w && !!size.h && <CropFrame session={session} frame={size} />}
      </div>
    </div>
  )
}

export default function PreviewExport({ preset, folder, photo, frames, close, save, confirmLabel }: Props) {
  const keywords = useKeywordEditor(preset, folder)
  const existing = useMemo(() => validPreview(preset.preview) && preset.preview, [preset.preview])
  const [source, select] = useState<Source>(existing ? 'original' : 'none')
  const [cropping, crop] = useState(false)
  const [problem, warn] = useState('')
  const stage = useRef<HTMLDivElement>(null)
  const left = useFileFrame('处理前')
  const right = useFileFrame('处理后')
  const files = useMemo(() => {
    if (left.image && right.image) return { before: left.image, after: right.image }
  }, [left.image, right.image])
  const current = useMemo(
    () => (source === 'photo' && frames && photo ? { frames, edit: photo.edit } : undefined),
    [source, frames?.before, frames?.after, photo?.edit],
  )
  const [loaded, ready] = useState<{ key: typeof current; frames?: PreviewFrames; error?: string }>()
  useEffect(() => {
    if (!current) return
    let active = true
    photoFrames(current.frames, current.edit).then(
      (frames) => active && ready({ key: current, frames }),
      (error) => active && ready({ key: current, error: reason(error) }),
    )
    return () => {
      active = false
    }
  }, [current])
  const local = source === 'files'
  const captured = current && loaded?.key === current ? loaded : undefined
  const images = local ? files : captured?.frames
  const session = useCrop({
    initial,
    photo: { w: images?.after.width ?? 1, h: images?.after.height ?? 1 },
    onCancel: close,
    onCrop: () => stage.current?.querySelector('input')?.focus(),
    zoom: (fit) => crop(!fit),
  })
  const box = cropping ? session.box : full
  const deferred = useDeferredValue(box)
  const encoded = useMemo<Encoded | undefined>(() => {
    if (!images) return
    try {
      return encodePreview(images, deferred)
    } catch (error) {
      return { error: reason(error) }
    }
  }, [images, deferred])
  const preview = source === 'original' && existing ? existing : encoded?.preview
  const error = (local && (left.error || right.error)) || captured?.error || encoded?.error || problem
  function pick(key: Source) {
    if (source === key) return
    warn('')
    session.update(initial)
    crop(false)
    select(key)
  }
  function submit() {
    try {
      const copy = { ...preset, keywords: keywords.value }
      // The shared code identifies the original resource, not this export.
      delete copy.hubCode
      if (preview) copy.preview = preview
      else delete copy.preview
      save(copy)
    } catch (error) {
      warn(reason(error))
    }
  }
  return (
    <Dialog title={confirmLabel ? '设置预览图和关键词' : '导出预设'} close={close}>
      <div className="lb-preview-export">
        <strong>{presetTitle(preset)}</strong>
        {keywords.input}
        <div className="lb-dialog-tabs" role="group" aria-label={tr('预览图来源')}>
          {existing && (
            <button aria-pressed={source === 'original'} onClick={() => pick('original')}>
              {tr('保留预览')}
            </button>
          )}
          <button
            disabled={!frames || !photo}
            title={!frames || !photo ? tr('请等待当前照片加载完成或结束临时预览。') : undefined}
            aria-pressed={source === 'photo'}
            onClick={() => pick('photo')}
          >
            {tr('当前照片')}
          </button>
          <button aria-pressed={local} onClick={() => pick('files')}>
            {tr('本地图片')}
          </button>
          <button aria-pressed={source === 'none'} onClick={() => pick('none')}>
            {tr('不带预览')}
          </button>
        </div>
        {local && (
          <div className="lb-preview-files">
            {left.input}
            {right.input}
          </div>
        )}
        {images && (
          <div className="lb-preview-tools">
            <button aria-pressed={!cropping} onClick={() => crop(false)}>
              {tr('整张')}
            </button>
            <button aria-pressed={cropping} onClick={() => crop(true)}>
              {tr('截取局部')}
            </button>
            {cropping && (
              <button onClick={() => session.update(initial)}>
                <RotateCcw size={13} />
                {tr('重置选框')}
              </button>
            )}
            {encoded?.width && (
              <span>{encoded.width} × {encoded.height} px</span>
            )}
          </div>
        )}
        <div className="lb-preview-stage" ref={stage}>
          {images && cropping && <CropArea session={session} frame={images.after} />}
          <PreviewPair key={source} preview={preview} label={presetTitle(preset)} />
        </div>
        {error ? (
          <p role="alert" className="lb-error">
            {tr(error)}
          </p>
        ) : (
          <p>
            {source === 'none'
              ? tr('分享预设参数、关键词和内含滤镜，不附图片。')
              : source === 'original'
                ? tr('保留这款预设自带的两张缩略图。')
                : source === 'photo'
                  ? current
                    ? tr('使用原图和当前效果（含可见图层），请确认与预设相符。')
                    : tr('当前画面尚未就绪，请先结束编辑或等待照片加载。')
                  : tr('请选择构图一致的两张图片。支持 JPG、PNG、WebP，单张最多 32 MiB。')}
            {images && cropping && tr(' 拖动选框或边角调整范围。')}
            {preview && tr(' 拖动分隔线对比。')}
          </p>
        )}
      </div>
      <footer>
        {preview && <span className="lb-preview-notice">{tr('将附带两张缩略图')}</span>}
        <button onClick={close}>{tr('取消')}</button>
        <button
          className="primary"
          disabled={keywords.invalid || deferred !== box || (!preview && source !== 'none')}
          onClick={submit}
        >
          {confirmLabel ? <Check size={14} /> : <FileDown size={14} />}
          {tr(confirmLabel) || tr('保存 ISLOOK')}
        </button>
      </footer>
    </Dialog>
  )
}
