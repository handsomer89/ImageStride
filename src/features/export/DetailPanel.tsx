import { useEffect, useRef, useState } from 'react'
import { ScanSearch, RotateCcw } from 'lucide-react'
import { sizeOf, type Photo } from '../../core/model'
import { upscale, supportsDetail } from '../../engine/detail'
import { method, installed, preferred } from '../../platform/models'
import { classicDetail, detailFor, defaultRegions, type DetailSettings } from '../../engine/masks/detail'
import { outputFor } from '../../engine/render'
import { Fold, Slider } from '../editor/Adjust'
import { ModelNeeded, useModels, type OpenModels } from '../models/ModelCenter'
import DetailReview from './DetailReview'
import './detail-panel.css'

// The model enhances the cropped photograph. Text and graphic layers are
// rendered separately at delivery resolution and must never go into the model.
export function detailSource(photo: Photo, decoded?: HTMLCanvasElement) {
  return outputFor(
    { ...photo, edit: { ...photo.edit, layers: undefined } },
    0,
    false,
    undefined,
    undefined,
    decoded,
  )
}

type Props = {
  photo: Photo
  open: OpenModels
  onChange: (value?: DetailSettings) => void
  onCrop: () => void
}

export default function DetailPanel({ photo, open, onChange, onCrop }: Props) {
  const { state } = useModels()
  const { width, height } = sizeOf(photo)
  const active = photo.edit.detail
  const [draft, setDraft] = useState<DetailSettings>()
  const choice = method('upscale')
  const value = draft ?? active ?? detailFor(choice)
  const classic = value.model === 'bicubic'
  const ai =
    choice === 'quick' || (choice === 'bicubic' && installed('quick') && !installed('detail'))
      ? 'quick'
      : 'detail'
  const target = preferred('upscale').selected.id === 'quick' ? 'quick' : 'detail'
  const saved = useRef<DetailSettings | undefined>(undefined)
  function select(useAI: boolean) {
    if (!useAI) {
      if (!classic) saved.current = value
      change(classicDetail, true)
    } else if (!installed(ai)) open([target])
    else if (!active || classic || (value.model ?? 'detail') !== ai) {
      const prior = saved.current
      change(prior && (prior.model ?? 'detail') === ai ? prior : detailFor(ai), true)
    }
  }
  const [pending, setPending] = useState(false)
  const [image, setImage] = useState<HTMLCanvasElement>()
  const [error, setError] = useState('')
  const request = useRef(0)
  useEffect(() => {
    setDraft(undefined)
    setImage(undefined)
    setPending(false)
    setError('')
    return () => {
      request.current++
    }
  }, [photo.edit])
  function change(settings: DetailSettings, commit: boolean) {
    if (commit) {
      setDraft(undefined)
      onChange(settings)
    } else setDraft(settings)
  }
  async function review() {
    const token = ++request.current
    setPending(true)
    setError('')
    try {
      const source = await detailSource(photo)
      if (token === request.current) setImage(source)
    } catch {
      if (token === request.current) setError('读取失败，请检查原片和编辑设置。')
    } finally {
      if (token === request.current) setPending(false)
    }
  }
  const segmented = state.segment?.state === 'ready'
  const needed = value.model === 'bicubic' ? target : (value.model ?? 'detail')
  const ready = state[needed]?.state === 'ready'
  return (
    <Fold
      title="超清放大"
      actions={
        active && (
          <button title="移除超清设置" onClick={() => onChange()}>
            <RotateCcw size={14} />
          </button>
        )
      }
    >
      {!supportsDetail(width, height) ? (
        <div className="detail-note">
          当前为 {width} × {height}。裁剪至 838 万像素以内且长边不超过 5120 像素，即可使用超清。
          <button onClick={onCrop}>前往裁剪</button>
        </div>
      ) : (
        <>
          <div role="group" aria-label="放大方式" className="repair-modes">
            <button aria-pressed={classic} onClick={() => select(false)}>
              经典放大
            </button>
            <button aria-pressed={!classic} onClick={() => select(true)}>
              AI 超清
            </button>
          </div>
          <div className="effect-ab">
            <span>{classic ? '插值放大 · 保留原有质感' : '增强细节 · 适合小图和裁切照片'}</span>
            <button onClick={() => open([], 'upscale')}>选择算法</button>
          </div>
          {!ready && <ModelNeeded ids={[needed]} title="安装 AI 超清" open={open} />}
          {!classic && ready && (
            <>
              <div className="detail-preset">
                <button
                  aria-pressed={!value.regions}
                  onClick={() => change({ ...value, regions: undefined }, true)}
                >
                  全图
                </button>
                <button
                  aria-pressed={!!value.regions}
                  onClick={() =>
                    segmented
                      ? change({ ...value, regions: value.regions ?? defaultRegions }, true)
                      : open(['segment'])
                  }
                >
                  {segmented ? '分区' : '安装智能选区'}
                </button>
              </div>
              {value.regions ? (
                (
                  [
                    ['face', '人脸'],
                    ['body', '身体'],
                    ['background', '背景'],
                  ] as const
                ).map(([key, label]) => {
                  const update = (n: number, done: boolean) =>
                    change({ ...value, regions: { ...value.regions!, [key]: n } }, done)
                  return (
                    <Slider
                      name={label + '超清'}
                      key={key}
                      value={value.regions![key]}
                      reset={defaultRegions[key]}
                      onDrag={(n) => update(n, false)}
                      onCommit={(n) => update(n, true)}
                    />
                  )
                })
              ) : (
                <Slider
                  name="全图超清"
                  value={value.strength}
                  reset={detailFor(value.model ?? 'detail').strength}
                  onDrag={(n) => change({ ...value, strength: n }, false)}
                  onCommit={(strength) => change({ ...value, strength }, true)}
                />
              )}
              <button
                className="detail-open is-intensive"
                title="使用 AI 模型放大局部，计算量较高"
                disabled={pending || (!!value.regions && !segmented)}
                onClick={review}
              >
                <ScanSearch size={14} />
                {pending ? '正在读取原图…' : '预览细节'}
              </button>
            </>
          )}
          <label className="detail-enable">
            <input
              type="checkbox"
              checked={!!active}
              disabled={!classic && !ready && !active}
              onChange={(e) => onChange(e.target.checked ? value : undefined)}
            />
            导出时放大 2 倍
            <small>
              {width * 2} × {height * 2}
            </small>
          </label>
          <p className="detail-note">
            {error ||
              (classic
                ? '经典放大无需安装模型，导出时使用双三次插值。'
                : value.regions && !segmented
                  ? '请安装智能选区，或使用全图增强。'
                  : '调整强度会启用超清导出。点击预览检查五官和发丝，工作区保持原尺寸。')}
          </p>
          {image && (
            <DetailReview
              image={image}
              onClose={() => setImage(undefined)}
              run={(crop, signal, area) =>
                upscale(crop, { ...value, signal, preview: { source: image, area } })
              }
            />
          )}
        </>
      )}
    </Fold>
  )
}
