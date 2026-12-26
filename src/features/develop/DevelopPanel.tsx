import { useEffect, useRef, useState } from 'react'
import {
  Aperture,
  Droplet,
  Focus,
  RotateCcw,
  Square,
  SquareCheck,
  Triangle,
  WandSparkles,
  SunMedium,
} from 'lucide-react'
import { patchValues, setSoftExposure, groups, labels, type Key, type Photo } from '../../core/model'
import { detailPixels } from '../../engine/pipeline'
import { applyNetwork, networkCapable } from '../../engine/develop/neural'
import { measuredNoise, type NoiseMeasurement } from '../../engine/develop/meter'
import { matchesDecode, noiseMeasurement } from '../../engine/develop/reference'
import { automaticAI, manualSettings, settingsForEditing } from '../../engine/develop/rawRecipes'
import { profileLabels, type ProfileId } from '../../engine/develop/profile'
import {
  cameraLabel,
  decodeVariant,
  developDefaults,
  presenceKeys,
  type DevelopSettings,
} from '../../engine/develop/settings'
import { installed, method } from '../../platform/models'
import { Fold, Slider, Histogram, range, grad, autoTone } from '../editor/Adjust'
import { NoiseControls, PresenceControls } from './NoiseControls'
import NoiseReview from './NoiseReview'
import type { MaskProps } from '../masks/MaskTools'
import './develop.css'

type Props = MaskProps & {
  photo: Photo
  processed: HTMLCanvasElement
  sampling: boolean
  sample: (on: boolean) => void
  showDetails: boolean
  onShowDetails: () => void
  onLight: (tab: 'lighting' | 'lens') => void
  onMatchColor: () => void
  onFinish: () => void
  compareClassic: boolean
  onClassic: (on: boolean) => void
  compare: boolean
  onCompare: (on: boolean) => void
}

const sections = ['基本', '细节 · 降噪', '效果'] as const
const wb = [
  ['原照', 0, 0],
  ['日光', 8, 0],
  ['阴天', 20, 2],
  ['阴影', 34, 5],
  ['白炽灯', -38, 3],
  ['荧光灯', -14, 18],
  ['闪光灯', 12, 1],
] as const

export default function DevelopPanel({
  photo,
  original,
  processed,
  edit,
  base,
  onChange,
  open,
  overlay,
  onOverlay,
  sample,
  sampling,
  compare,
  onCompare,
  compareClassic,
  onClassic,
  showDetails,
  onShowDetails,
  onLight,
  onMatchColor,
  onFinish,
}: Props) {
  const camera = photo.camera
  const [review, setReview] = useState<DevelopSettings>()
  const [index, select] = useState(0)
  const refs = useRef<(HTMLDivElement | null)[]>([])
  const active = typeof overlay === 'object' ? overlay.layer : null
  const [preset, setPreset] = useState(-1)
  const v = settingsForEditing(edit.develop, method('noise'))
  const meta = cameraLabel(camera)
  const tooLarge = !networkCapable(photo.width, photo.height)
  const hasAI = !tooLarge && (installed('denoise') || installed('drunet'))
  useEffect(() => {
    if (showDetails) {
      go(1)
      onShowDetails()
    }
  }, [showDetails])
  const update = (settings: DevelopSettings, title?: string) => {
    onChange({ ...base, develop: manualSettings(settings) }, title)
  }
  const classic = (current: DevelopSettings, noise?: NoiseMeasurement) =>
    measuredNoise(noise ?? noiseMeasurement(original), { ...current, neural: 0 }, camera?.iso)
  const automatic = (current: DevelopSettings, noise?: NoiseMeasurement) => {
    const selected = method('noise')
    if (hasAI && (selected === 'drunet' || selected === 'denoise'))
      return automaticAI(current, selected, photo.raw ? camera : undefined)
    return classic(current, noise)
  }
  const controls = {
    value: v,
    raw: !!photo.raw,
    camera,
    hasAI,
    classic,
    estimating: !!photo.raw && !matchesDecode(original, decodeVariant(v)),
    tooLarge,
    onChange: update,
    auto: () => update(automatic(v), '自动降噪'),
  }
  function reset(names: Key[], label: string) {
    return (
      <button
        title={'重置' + label}
        className="reset"
        aria-label={'重置' + label}
        onClick={() =>
          onChange(patchValues(base, Object.fromEntries(names.map((k) => [k, 0])), false), '重置' + label)
        }
      >
        <RotateCcw size={13} />
      </button>
    )
  }
  function slider(key: Key) {
    return (
      <Slider
        name={labels[key]}
        key={key}
        value={edit.values[key]}
        bg={grad[key]}
        {...range(key)}
        onDrag={(n) => onChange(patchValues(base, { [key]: n }))}
        onCommit={(n) => onChange(patchValues(base, { [key]: n }), labels[key])}
      />
    )
  }
  function go(i: number) {
    select(i)
    if (i !== 0) sample(false)
    if (i !== 1 && active === 'edges') onOverlay(false)
    refs.current[i]?.scrollIntoView({ block: 'start' })
  }
  function clip(which: 'shadows' | 'highlights') {
    const other = which === 'shadows' ? 'highlights' : 'shadows'
    onOverlay(
      active === 'clipping'
        ? { layer: other }
        : active === which
          ? false
          : active === other
            ? { layer: 'clipping' }
            : { layer: which },
    )
  }
  const chosen = wb[preset]
  const selected =
    chosen && chosen[1] === edit.values.temp && chosen[2] === edit.values.tint
      ? preset
      : edit.values.temp === 0 && edit.values.tint === 0
        ? 0
        : -1
  const busy = !!(
    v.luminance ||
    v.colorNoise ||
    v.blotches ||
    v.amount ||
    v.brightDetail ||
    v.fbdd ||
    v.neural
  )
  return (
    <div className="ac-panel">
      <div
        className="ac-top"
        ref={(node) => {
          refs.current[0] = node
        }}
      >
        <div className="panel-title">
          <span>调色 {photo.raw && <em>RAW</em>}</span>
          <button
            className="auto"
            onClick={() => onChange(patchValues(base, autoTone(original)), '自动调色')}
          >
            <WandSparkles size={14} />
            自动
          </button>
        </div>
        <div className="ac-hist">
          <Histogram image={processed} />
          <button
            title="显示阴影剪切 · 蓝色"
            aria-label="阴影剪切警告"
            aria-pressed={active === 'shadows' || active === 'clipping'}
            onClick={() => clip('shadows')}
          >
            <Triangle size={12} />
          </button>
          <button
            title="显示高光溢出 · 红色"
            aria-label="高光溢出警告"
            aria-pressed={active === 'highlights' || active === 'clipping'}
            onClick={() => clip('highlights')}
          >
            <Triangle size={12} />
          </button>
        </div>
        {photo.raw && (
          <div className="ac-meta" title={[camera?.make, camera?.model].filter(Boolean).join(' ')}>
            {meta || 'RAW　' + photo.width + ' × ' + photo.height + ' px'}
          </div>
        )}
      </div>
      <div className="ac-short ac-processing">
        {photo.raw && (
          <button
            disabled={controls.estimating}
            onClick={() => {
              go(1)
              controls.auto()
            }}
          >
            一键降噪
          </button>
        )}
        <button onClick={onMatchColor} title="选一张照片作参考，检查多张的曝光、白平衡和影调后统一应用">
          多图色彩统一
        </button>
        <button onClick={onFinish} title="色阶与分级、可选颜色、三原色校准，在预设上继续调色">
          后调色
        </button>
      </div>
      <nav className="ac-nav" aria-label="调色分区">
        {sections.map((section, i) => (
          <button key={i} aria-pressed={index === i} onClick={() => go(i)}>
            {section}
            {i === 1 && busy && <i />}
          </button>
        ))}
      </nav>
      <div className="ac-block">
        {photo.raw && (
          <div className="ac-profile">
            <label>
              <span>RAW 影调</span>
              <select
                aria-label="RAW 影调"
                value={v.profile?.kind ?? ''}
                onChange={(e) => {
                  const id = e.target.value as ProfileId | ''
                  const next = { ...v }
                  if (id) next.profile = { kind: id, amount: v.profile?.amount || 100 }
                  else delete next.profile
                  update(next, 'RAW 影调 · ' + (id ? profileLabels[id] : '原始解码'))
                }}
              >
                <option value="">原始解码</option>
                {Object.entries(profileLabels).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {v.profile && (
              <Slider
                name="影调强度"
                min={0}
                max={100}
                reset={100}
                value={v.profile.amount}
                onDrag={(amount) => update({ ...v, profile: { kind: v.profile!.kind, amount } })}
                onCommit={(amount) =>
                  update({ ...v, profile: { kind: v.profile!.kind, amount } }, 'RAW 影调强度')
                }
              />
            )}
            <label
              className="ac-recover"
              title="从 RAW 重新解码，压缩强光，保留白纱和花瓣的层次。原始传感器已经过曝的部分无法完全恢复。"
            >
              <input
                type="checkbox"
                checked={!!v.recover}
                onChange={(e) => {
                  const next = { ...v }
                  if (e.target.checked) next.recover = true
                  else delete next.recover
                  update(next, next.recover ? '开启 RAW 高光保护' : '关闭 RAW 高光保护')
                }}
              />
              高光保护
              <small>重新解码 RAW</small>
            </label>
          </div>
        )}
        <Fold
          title="白平衡"
          actions={
            <div className="ac-choice ac-balance">
              <select
                value={selected}
                aria-label="白平衡预设"
                onChange={(e) => {
                  const i = +e.target.value
                  if (!wb[i]) return
                  setPreset(i)
                  onChange(patchValues(base, { temp: wb[i][1], tint: wb[i][2] }), '白平衡 · ' + wb[i][0])
                }}
              >
                <option value={-1} disabled>
                  自定义
                </option>
                {wb.map(([name], i) => (
                  <option key={name} value={i}>
                    {name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                aria-label="白平衡吸管"
                title="在原片上取中性灰"
                aria-pressed={sampling}
                onClick={() => sample(!sampling)}
              >
                <Droplet size={15} />
              </button>
              {reset(groups[0].keys, '白平衡')}
            </div>
          }
        >
          {groups[0].keys.map(slider)}
        </Fold>
        <Fold
          title="光线"
          actions={
            <>
              <button
                className="ac-exposure"
                aria-pressed={!!edit.softExposure}
                title={
                  edit.softExposure
                    ? '提亮时保留更多高光层次，点击切换到线性曝光'
                    : '当前为线性曝光，点击柔化亮部过渡'
                }
                onClick={() =>
                  onChange(
                    setSoftExposure(base, !base.softExposure),
                    base.softExposure ? '线性曝光' : '柔和曝光',
                  )
                }
              >
                {edit.softExposure ? <SquareCheck size={14} /> : <Square size={14} />}
                柔和曝光
              </button>
              {reset(groups[1].keys, '光线')}
            </>
          }
        >
          {groups[1].keys.map(slider)}
        </Fold>
        <Fold title="颜色" actions={reset(groups[2].keys, '颜色')}>
          {groups[2].keys.map(slider)}
        </Fold>
      </div>
      <div
        ref={(node) => {
          refs.current[1] = node
        }}
        className="ac-block"
      >
        <Fold
          title="细节"
          actions={
            <button className="ac-pixels" onClick={() => setReview(v)} title="查看原片局部降噪前后">
              <Focus size={14} />
              100% 对比
            </button>
          }
        >
          <NoiseControls
            {...controls}
            open={open}
            comparing={compareClassic}
            onClassic={(on) => {
              onOverlay(false)
              onClassic(on)
            }}
            edges={active === 'edges'}
            previewEdges={(on) => onOverlay(on ? { layer: 'edges' } : false)}
            beforeAfter={compare}
            toggle={() => {
              onOverlay(false)
              onCompare(!compare)
            }}
          />
        </Fold>
      </div>
      <div
        ref={(node) => {
          refs.current[2] = node
        }}
        className="ac-block"
      >
        <Fold
          title="效果"
          actions={
            <button
              title="重置效果组"
              className="reset"
              onClick={() => {
                const next = { ...v }
                for (const key of presenceKeys) next[key] = developDefaults[key]
                onChange(
                  { ...patchValues(base, { vignette: 0, grain: 0 }, false), develop: manualSettings(next) },
                  '重置效果组',
                )
              }}
            >
              <RotateCcw size={13} />
            </button>
          }
        >
          <PresenceControls value={v} onChange={update} />
          {slider('vignette')}
          {slider('grain')}
          <div className="ac-short">
            <button onClick={() => onLight('lighting')}>
              <SunMedium size={14} />
              光影重塑
            </button>
            <button onClick={() => onLight('lens')}>
              <Aperture size={14} />
              镜头虚化
            </button>
          </div>
        </Fold>
      </div>
      {review && (
        <NoiseReview
          photo={photo}
          iso={camera?.iso}
          settings={review}
          render={async (input, settings, signal, region) => {
            const cleaned = settings.neural
              ? await applyNetwork(
                  input,
                  settings.neural,
                  signal,
                  region,
                  undefined,
                  undefined,
                  settings.model,
                )
              : input
            signal.throwIfAborted()
            return detailPixels(cleaned, settings)
          }}
          controls={(noise) => (
            <NoiseControls
              {...controls}
              open={(ids) => {
                setReview(undefined)
                open(ids)
              }}
              value={review}
              estimating={!noise}
              classic={(current) => classic(current, noise)}
              onChange={(next) => setReview(next)}
              auto={() => setReview(automatic(review, noise))}
            />
          )}
          onClose={() => setReview(undefined)}
          onApply={() => {
            update(review, '细节与降噪')
            setReview(undefined)
          }}
        />
      )}
    </div>
  )
}
