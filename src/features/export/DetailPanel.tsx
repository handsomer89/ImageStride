import { ModelButton } from '../models/ModelHint'
import { tr } from '../../i18n/index'
import { useEffect, useRef, useState } from 'react'
import { ScanSearch } from 'lucide-react'
import type { Photo } from '../../core/model'
import { upscale } from '../../engine/detail'
import { method, installed, preferred } from '../../platform/models'
import { classicDetail, detailFor, defaultRegions, type DetailSettings } from '../../engine/masks/detail'
import { outputFor } from '../../engine/render'
import { Slider } from '../editor/Adjust'
import { ModelNeeded, useModels, type OpenModels } from '../models/ModelCenter'
import DetailReview from './DetailReview'
import './detail-panel.css'

// The model enhances the cropped photograph. Text and graphic layers are
// rendered separately at delivery resolution and must never go into the model.
export function detailSource(photo: Photo, decoded?: HTMLCanvasElement, signal?: AbortSignal) {
  return outputFor(
    { ...photo, edit: { ...photo.edit, layers: undefined } },
    0,
    false,
    undefined,
    signal ? { signal } : undefined,
    decoded,
  )
}

type Props = {
  photo: Photo
  open: OpenModels
  onChange: (value: DetailSettings) => void
}

export default function DetailPanel({ photo, open, onChange }: Props) {
  const { state } = useModels()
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
      if (!active || !classic) change(classicDetail, true)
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
    if (!photo.edit.detail) saved.current = undefined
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
      if (token === request.current) setError(tr('读取失败，请检查原片和编辑设置。'))
    } finally {
      if (token === request.current) setPending(false)
    }
  }
  const segmented = state.segment?.state === 'ready'
  const needed = value.model === 'bicubic' ? target : (value.model ?? 'detail')
  const ready = state[needed]?.state === 'ready'
  return (
    <>
      <div role="group" aria-label={tr('放大方式')} className="repair-modes">
        <button aria-pressed={!!active && classic} onClick={() => select(false)}>
          {tr('经典放大')}
        </button>
        <button aria-pressed={!!active && !classic} onClick={() => select(true)}>
          {tr('AI 超清')}
        </button>
      </div>
      {!ready && <ModelNeeded ids={[needed]} title="安装 AI 超清" open={open} />}
      {!classic && ready && (
        <>
          <div className="detail-preset">
            <button
              aria-pressed={!value.regions}
              onClick={() => change({ ...value, regions: undefined }, true)}
            >
              {tr('全图')}
            </button>
            <button
              aria-pressed={!!value.regions}
              onClick={() =>
                segmented
                  ? change({ ...value, regions: value.regions ?? defaultRegions }, true)
                  : open(['segment'])
              }
            >
              {segmented ? tr('分区') : tr('安装智能选区')}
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
                  name={tr('{0}超清', tr(label))}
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
          <ModelButton
            requires={!pending && value.regions ? ['segment'] : undefined}
            className="detail-open is-intensive"
            title={tr('使用 AI 模型放大局部，计算量较高')}
            disabled={pending || (!!value.regions && !segmented)}
            onClick={review}
          >
            <ScanSearch size={14} />
            {pending ? tr('正在读取原图…') : tr('预览细节')}
          </ModelButton>
        </>
      )}
      {error && (
        <p className="detail-note" role="alert">
          {tr(error)}
        </p>
      )}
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
  )
}
