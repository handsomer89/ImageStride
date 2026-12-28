import { tr } from '../../i18n/index'
import { useEffect, useRef, useState } from 'react'
import {
  Aperture,
  Droplet,
  Focus,
  Images,
  SlidersHorizontal,
  Square,
  SquareCheck,
  Triangle,
  WandSparkles,
  SunMedium,
} from 'lucide-react'
import { patchValues, setSoftExposure, sizeOf, groups, labels, type Key, type Photo } from '../../core/model'
import { supportsDetail } from '../../engine/masks/detail'
import { detailPixels } from '../../engine/pipeline'
import { applyNetwork, networkCapable } from '../../engine/develop/neural'
import { measuredNoise, type NoiseMeasurement } from '../../engine/develop/meter'
import { matchesDecode, noiseMeasurement } from '../../engine/develop/reference'
import {
  automaticAI,
  manualSettings,
  rawStart,
  sameDetails,
  settingsForEditing,
} from '../../engine/develop/rawRecipes'
import { profileLabels, type ProfileId } from '../../engine/develop/profile'
import {
  cameraLabel,
  decodeVariant,
  developDefaults,
  presenceKeys,
  type DevelopSettings,
} from '../../engine/develop/settings'
import { installed, method } from '../../platform/models'
import { Slider, Histogram, range, grad, autoTone } from '../editor/Adjust'
import DetailPanel from '../export/DetailPanel'
import DevelopSection, { type DevelopGroup } from './DevelopSection'
import { useDevelopFolds } from './DevelopFolds'
import { NoiseControls, PresenceControls } from './NoiseControls'
import NoiseReview from './NoiseReview'
import type { MaskProps } from '../masks/MaskTools'
import './develop.css'

type Props = MaskProps & {
  photo: Photo
  processed: HTMLCanvasElement
  sampling: boolean
  sample: (on: boolean) => void
  onCrop: () => void
  revealTerm?: string
  onRevealTerm?: () => void
  onLight: (tab: 'lighting' | 'lens') => void
  onMatchColor?: () => void
  compareClassic: boolean
  onClassic: (on: boolean) => void
  compare: boolean
  onCompare: (on: boolean) => void
}

function requestedGroup(term: string, raw: boolean): DevelopGroup | undefined {
  if (/超清|放大|超分|双三次|细节增强|Real-ESRGAN|QuickSRNet/i.test(term)) return '超清放大'
  if (/降噪|去噪|噪点|杂色|彩斑|彩噪|高感人像|锐化|细节|白衣层次|明亮度/.test(term)) return '细节 · 降噪'
  if (/高光保护|自然人像|RAW|影调|原始解码/i.test(term)) return raw ? 'RAW 影调' : undefined
  if (/白平衡|吸管|色温|色调/.test(term)) return '白平衡'
  if (/纹理|清晰度|去除薄雾|暗角|颗粒|效果/.test(term)) return '效果'
  if (/饱和度|颜色|色彩/.test(term)) return '颜色'
  if (/曝光|光线|对比度|高光|阴影|黑白|色阶|自动/.test(term)) return '光线'
}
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
  onCrop,
  revealTerm,
  onRevealTerm,
  onLight,
  onMatchColor,
}: Props) {
  const camera = photo.camera
  const [review, setReview] = useState<DevelopSettings>()
  const [detailRevision, resetDetailMode] = useState(0)
  const { expanded, setOpen } = useDevelopFolds()
  const panel = useRef<HTMLDivElement>(null)
  const active = typeof overlay === 'object' ? overlay.layer : null
  const [preset, setPreset] = useState(-1)
  const v = settingsForEditing(edit.develop, method('noise'))
  const meta = cameraLabel(camera)
  const tooLarge = !networkCapable(photo.width, photo.height)
  const cropped = sizeOf(photo)
  const canUpscale = supportsDetail(cropped.width, cropped.height)
  const hasAI = !tooLarge && (installed('denoise') || installed('drunet'))
  useEffect(() => {
    const group = revealTerm ? requestedGroup(revealTerm, !!photo.raw) : undefined
    if (group) reveal(group)
    if (revealTerm) onRevealTerm?.()
  }, [revealTerm])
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
  function leaveDetailTools() {
    if (active === 'edges') onOverlay(false)
    if (compareClassic) onClassic(false)
    if (compare) onCompare(false)
  }
  function section(title: DevelopGroup, adjusted: boolean, onReset: () => void) {
    return {
      title,
      adjusted,
      expanded: !!expanded[title],
      onReset,
      onToggle() {
        if (expanded[title]) {
          if (title === '白平衡' && sampling) sample(false)
          if (title === '细节 · 降噪') leaveDetailTools()
        }
        setOpen(title, !expanded[title])
      },
    }
  }
  function basic(title: DevelopGroup, keys: Key[]) {
    return section(
      title,
      keys.some((key) => !!edit.values[key]),
      () => {
        if (title === '白平衡' && sampling) sample(false)
        onChange(patchValues(base, Object.fromEntries(keys.map((key) => [key, 0])), false), '重置' + title)
      },
    )
  }
  // Only explicit tool requests move keyboard focus. Opening an ordinary
  // heading never scrolls the panel or closes a different section.
  function reveal(title: DevelopGroup) {
    if (title !== '白平衡' && sampling) sample(false)
    if (title !== '细节 · 降噪' && active === 'edges') onOverlay(false)
    setOpen(title, true)
    panel.current?.querySelector<HTMLButtonElement>('[data-group="' + title + '"] .ac-toggle')?.focus()
  }
  function slider(key: Key) {
    const name = key === 'sharpness' ? '原有锐化' : labels[key]
    return (
      <Slider
        name={name}
        key={key}
        value={edit.values[key]}
        bg={grad[key]}
        {...range(key)}
        onDrag={(n) => onChange(patchValues(base, { [key]: n }))}
        onCommit={(n) => onChange(patchValues(base, { [key]: n }), name)}
      />
    )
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
  const hasEffects = !!(edit.values.vignette || edit.values.grain || presenceKeys.some((key) => v[key]))
  return (
    <div className="ac-panel" ref={panel}>
      <div className="ac-top">
        <div className="panel-title">
          <span>{tr('调色')} {photo.raw && <em>RAW</em>}</span>
          {onMatchColor && (
            <button
              type="button"
              className="ac-match"
              aria-label={tr('多图色彩统一')}
              aria-haspopup="dialog"
              title={tr('多图色彩统一 · 选一张照片作参考，分别匹配曝光、白平衡和影调')}
              onClick={onMatchColor}
            >
              <Images size={14} />
              {tr('多图对色')}
            </button>
          )}
          <button
            className="auto"
            onClick={() => {
              reveal('光线')
              onChange(patchValues(base, autoTone(original)), '自动调色')
            }}
          >
            <WandSparkles size={14} />
            {tr('自动')}
          </button>
        </div>
        <div className="ac-hist">
          <Histogram image={processed} />
          <button
            title={tr('显示阴影剪切 · 蓝色')}
            aria-label={tr('阴影剪切警告')}
            aria-pressed={active === 'shadows' || active === 'clipping'}
            onClick={() => clip('shadows')}
          >
            <Triangle size={12} />
          </button>
          <button
            title={tr('显示高光溢出 · 红色')}
            aria-label={tr('高光溢出警告')}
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
      {photo.raw && (
        <DevelopSection
          {...section('RAW 影调', !!(v.profile || v.recover), () => {
            const next = { ...v }
            delete next.profile
            delete next.recover
            update(next, '重置 RAW 影调')
          })}
          resetLabel="重置 RAW 影调"
        >
          <div className="ac-profile">
            <label>
              <span>{tr('影调曲线')}</span>
              <select
                aria-label={tr('RAW 影调')}
                value={v.profile?.kind ?? ''}
                onChange={(e) => {
                  const id = e.target.value as ProfileId | ''
                  const next = { ...v }
                  if (id) next.profile = { kind: id, amount: v.profile?.amount || 100 }
                  else delete next.profile
                  update(next, 'RAW 影调 · ' + (id ? profileLabels[id] : '原始解码'))
                }}
              >
                <option value="">{tr('原始解码')}</option>
                {Object.entries(profileLabels).map(([id, label]) => (
                  <option key={id} value={id}>
                    {tr(label)}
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
              title={tr('从 RAW 重新解码，压缩强光，保留白纱和花瓣的层次。原始传感器已经过曝的部分无法完全恢复。')}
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
              {tr('高光保护')}
              <small>{tr('重新解码 RAW')}</small>
            </label>
          </div>
        </DevelopSection>
      )}
      <DevelopSection
        {...basic('白平衡', groups[0].keys)}
        actions={
          expanded['白平衡'] && (
            <div className="ac-choice ac-balance">
              <select
                value={selected}
                aria-label={tr('白平衡预设')}
                onChange={(e) => {
                  const i = +e.target.value
                  if (!wb[i]) return
                  setPreset(i)
                  onChange(patchValues(base, { temp: wb[i][1], tint: wb[i][2] }), '白平衡 · ' + wb[i][0])
                }}
              >
                <option value={-1} disabled>
                  {tr('自定义')}
                </option>
                {wb.map(([name], i) => (
                  <option key={name} value={i}>
                    {tr(name)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                aria-label={tr('白平衡吸管')}
                title={tr('在原片上取中性灰')}
                aria-pressed={sampling}
                onClick={() => sample(!sampling)}
              >
                <Droplet size={15} />
              </button>
            </div>
          )
        }
      >
        {groups[0].keys.map(slider)}
      </DevelopSection>
      <DevelopSection
        {...basic('光线', groups[1].keys)}
        actions={
          expanded['光线'] && (
            <button
              className="ac-exposure"
              aria-pressed={!!edit.softExposure}
              title={
                edit.softExposure
                  ? tr('提亮时保留更多高光层次，点击切换到线性曝光')
                  : tr('当前为线性曝光，点击柔化亮部过渡')
              }
              onClick={() =>
                onChange(
                  setSoftExposure(base, !base.softExposure),
                  base.softExposure ? '线性曝光' : '柔和曝光',
                )
              }
            >
              {edit.softExposure ? <SquareCheck size={14} /> : <Square size={14} />}
              {tr('柔和曝光')}
            </button>
          )
        }
      >
        {groups[1].keys.map(slider)}
      </DevelopSection>
      <DevelopSection {...basic('颜色', groups[2].keys)}>{groups[2].keys.map(slider)}</DevelopSection>
      <DevelopSection
        {...section('细节 · 降噪', !!edit.values.sharpness || !sameDetails(v, developDefaults), () => {
          leaveDetailTools()
          // Clear remembered classic and neural strengths along with
          // the visible values, even when this group stays expanded.
          resetDetailMode((n) => n + 1)
          onChange(
            { ...patchValues(base, { sharpness: 0 }, false), develop: manualSettings(rawStart('原始', v)) },
            '重置细节与降噪',
          )
        })}
        resetLabel="重置细节与降噪"
        actions={
          <>
            {photo.raw && !expanded['细节 · 降噪'] && (
              <button
                type="button"
                className="ac-denoise"
                disabled={controls.estimating}
                title={controls.estimating ? tr('正在读取原片') : tr('按首选算法自动降噪，并展开细节参数')}
                onClick={() => {
                  reveal('细节 · 降噪')
                  controls.auto()
                }}
              >
                {tr('一键降噪')}
              </button>
            )}
            <button
              type="button"
              className="ac-pixels"
              onClick={() => {
                reveal('细节 · 降噪')
                setReview(v)
              }}
              title={tr('查看原片局部降噪前后')}
            >
              <Focus size={14} />
              {tr('100% 对比')}
            </button>
          </>
        }
      >
        <NoiseControls
          key={detailRevision}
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
          legacySharpness={!!base.values.sharpness && slider('sharpness')}
        />
      </DevelopSection>
      <DevelopSection
        {...section('超清放大', !!edit.detail && canUpscale, () => {
          if (base.detail) onChange({ ...base, detail: undefined }, '移除超清设置')
        })}
        actions={
          expanded['超清放大'] && canUpscale && (
            <button
              type="button"
              className="reset"
              aria-label={tr('选择超清算法')}
              title={tr('选择超清算法')}
              onClick={() => open([], 'upscale')}
            >
              <SlidersHorizontal size={14} />
            </button>
          )
        }
      >
        {canUpscale ? (
          <DetailPanel
            photo={photo}
            open={open}
            onChange={(detail) =>
              onChange({ ...base, detail }, detail.model === 'bicubic' ? '经典放大' : 'AI 超清')
            }
          />
        ) : (
          <div className="detail-note">
            {tr('当前为')} {cropped.width} × {cropped.height}{tr('。裁至 838 万像素以内且长边不超过 5120 像素可用。')}
            <button type="button" onClick={onCrop}>
              {tr('前往裁剪')}
            </button>
          </div>
        )}
      </DevelopSection>
      <DevelopSection
        {...section('效果', hasEffects, () => {
          const next = { ...v }
          for (const key of presenceKeys) next[key] = developDefaults[key]
          onChange(
            { ...patchValues(base, { vignette: 0, grain: 0 }, false), develop: manualSettings(next) },
            '重置效果组',
          )
        })}
        resetLabel="重置效果组"
      >
        <PresenceControls value={v} onChange={update} />
        {slider('vignette')}
        {slider('grain')}
        <div className="ac-short">
          <button onClick={() => onLight('lighting')}>
            <SunMedium size={14} />
            {tr('光影重塑')}
          </button>
          <button onClick={() => onLight('lens')}>
            <Aperture size={14} />
            {tr('镜头虚化')}
          </button>
        </div>
      </DevelopSection>
      {review && (
        <NoiseReview
          photo={photo}
          preview={original}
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
