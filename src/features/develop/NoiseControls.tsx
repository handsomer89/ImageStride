import { tr } from '../../i18n/index'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Eye, SlidersHorizontal, Columns2, EyeOff, RotateCcw, WandSparkles } from 'lucide-react'
import {
  type CameraInfo,
  developDefaults,
  adjustRange,
  noiseKeys,
  detailKeys,
  presenceKeys,
  type DevelopKey,
  type DevelopSettings,
} from '../../engine/develop/settings'
import { Slider } from '../editor/Adjust'
import { rawStart, rawStarts, sameDetails } from '../../engine/develop/rawRecipes'
import { installed, preferred } from '../../platform/models'
import type { OpenModels } from '../models/ModelCenter'

type Mode = 'classic' | 'ai' | 'hybrid'
export type Controls = {
  value: DevelopSettings
  raw: boolean
  camera?: CameraInfo
  hasAI: boolean
  tooLarge: boolean
  estimating?: boolean
  classic: (v: DevelopSettings) => DevelopSettings
  comparing?: boolean
  onClassic?: (active: boolean) => void
  open?: OpenModels
  onChange: (value: DevelopSettings, title?: string) => void
  auto: () => void
  edges?: boolean
  legacySharpness?: ReactNode
  previewEdges?: (active: boolean) => void
  beforeAfter?: boolean
  toggle?: () => void
}
export const developLabels: Record<DevelopKey, string> = {
  fbdd: 'RAW 降噪',
  neural: 'AI 降噪强度',
  luminance: '亮度降噪',
  luminanceDetail: '亮度细节',
  luminanceContrast: '亮度对比度',
  colorNoise: '颜色降噪',
  colorDetail: '颜色细节',
  colorSmoothness: '颜色平滑度',
  amount: '锐化数量',
  radius: '锐化半径',
  sharpenDetail: '锐化细节',
  masking: '锐化蒙版',
  texture: '纹理',
  clarity: '清晰度',
  dehaze: '去除薄雾',
}
function row({ value, onChange }: Pick<Controls, 'value' | 'onChange'>, key: DevelopKey, label?: string) {
  const update = (n: number, done: boolean) =>
    onChange({ ...value, [key]: n }, done ? developLabels[key] : undefined)
  return (
    <Slider
      key={key}
      name={label ?? developLabels[key]}
      accessibleName={developLabels[key]}
      {...adjustRange(key)}
      value={value[key]}
      reset={developDefaults[key]}
      onDrag={(n) => update(n, false)}
      onCommit={(n) => update(n, true)}
    />
  )
}
function reset({ value, onChange }: Pick<Controls, 'value' | 'onChange'>, keys: DevelopKey[], title: string) {
  return (
    <button
      className="reset"
      aria-label={tr('重置{0}', tr(title))}
      title={tr('重置{0}', tr(title))}
      onClick={() => {
        const next = { ...value }
        for (const k of keys) next[k] = developDefaults[k]
        if (keys.includes('amount')) delete next.brightDetail
        onChange(next, '重置' + title)
      }}
    >
      <RotateCcw size={13} />
    </button>
  )
}
export function PresenceControls(props: Pick<Controls, 'value' | 'onChange'>) {
  return <div className="ac-presence">{presenceKeys.map((k) => row(props, k))}</div>
}
export function NoiseControls(props: Controls) {
  const {
    raw,
    camera,
    value: v,
    hasAI,
    open,
    auto,
    onChange,
    edges,
    previewEdges,
    toggle,
    beforeAfter,
  } = props
  const classic = useRef<Pick<DevelopSettings, 'luminance' | 'colorNoise' | 'blotches'> | undefined>(
    undefined,
  )
  const strength = useRef(60)
  const choice = preferred('noise')
  const selected = choice.active?.id
  const model =
    selected === 'denoise' || selected === 'drunet' ? selected : installed('drunet') ? 'drunet' : 'denoise'
  const initialAI =
    hasAI && !v.neural && !v.luminance && !v.colorNoise && !v.blotches && selected !== 'manual'
  const inferred: Mode = v.neural
    ? v.luminance || v.colorNoise || v.blotches
      ? 'hybrid'
      : 'ai'
    : initialAI
      ? 'ai'
      : 'classic'
  // A zero strength bypasses that pass, but the user can still be holding
  // the slider. Keep the active controls until another edit takes over.
  const [manual, hold] = useState<{ mode: Mode; value: DevelopSettings; selected?: string }>()
  function clearMode(next?: DevelopSettings) {
    classic.current = undefined
    strength.current = 60
    hold(next ? { mode: 'classic', value: next, selected } : undefined)
  }
  const keep =
    manual &&
    manual.selected === selected &&
    manual.value.neural === v.neural &&
    manual.value.luminance === v.luminance &&
    manual.value.colorNoise === v.colorNoise &&
    manual.value.blotches === v.blotches &&
    (!v.neural || manual.value.model === v.model)
  useEffect(() => {
    if (manual && !keep) hold(undefined)
  }, [manual, keep])
  const now = keep ? manual.mode : inferred
  const controls = {
    value: v.neural ? v : { ...v, model: keep ? manual.value.model : model },
    onChange(next: DevelopSettings, title?: string) {
      hold({ mode: now, value: next, selected })
      onChange(next, title)
    },
  }
  function changeMode(mode: Mode) {
    if (mode !== 'classic' && !hasAI) {
      if (!props.tooLarge) open?.(choice.selected.id === 'denoise' ? ['denoise'] : ['drunet'], 'noise')
      return
    }
    hold(undefined)
    if (v.neural) strength.current = v.neural
    if (v.luminance || v.colorNoise || v.blotches)
      classic.current = {
        luminance: v.luminance,
        colorNoise: v.colorNoise,
        ...(v.blotches ? { blotches: v.blotches } : {}),
      }
    if (mode === 'classic') {
      const next = { ...v, ...classic.current, neural: 0 }
      onChange(next.luminance || next.colorNoise || next.blotches ? next : props.classic(next), '经典降噪')
      return
    }
    const next: DevelopSettings = { ...v, model, neural: strength.current }
    if (mode === 'ai') {
      delete next.blotches
      onChange({ ...next, luminance: 0, colorNoise: 0 }, 'AI 降噪')
    } else {
      const estimate = props.classic(next)
      const residual = classic.current ?? {
        luminance: Math.round(estimate.luminance * 0.35),
        colorNoise: Math.round(estimate.colorNoise * 0.5),
      }
      onChange({ ...next, ...residual }, '混合降噪')
    }
  }
  const fbdd = raw && camera?.bayer !== false
  return (
    <section className="ac-noise" aria-label={tr('细节与降噪')}>
      {raw && (
        <div role="group" aria-label={tr('RAW 细节起点')} className="ac-raw-start">
          <span>{tr('起点')}</span>
          {rawStarts.map((name) => {
            const next = rawStart(name, v, camera)
            const active = sameDetails(v, next)
            const hint =
              name === '原始'
                ? tr('仅还原降噪和锐化，保留调色与效果')
                : [
                    name === '高感人像' &&
                      (camera?.iso ? 'ISO ' + Math.round(camera.iso) : tr('缺少 ISO，按 800 估算')),
                    next.fbdd && tr('轻度 RAW 降噪'),
                    tr('亮度 ') + next.luminance,
                    tr('颜色 ') + next.colorNoise,
                    next.blotches && tr('彩斑 ') + next.blotches,
                    tr('锐化 ') + next.amount,
                    tr('蒙版 ') + next.masking,
                  ]
                    .filter(Boolean)
                    .join(' · ')
            return (
              <button
                type="button"
                key={name}
                aria-pressed={active}
                title={hint + (next.fbdd !== v.fbdd ? tr(' · 重新解码原片') : '')}
                onClick={() => {
                  clearMode(next)
                  if (!active) onChange(next, 'RAW 细节 · ' + name)
                }}
              >
                {tr(name)}
              </button>
            )
          })}
        </div>
      )}
      <div className="ac-line">
        <strong>{tr('减少杂色')}</strong>
        <button
          disabled={props.estimating}
          title={props.estimating ? tr('正在读取原片') : tr('根据首选算法设置降噪初始值')}
          onClick={() => {
            clearMode()
            auto()
          }}
        >
          <WandSparkles size={13} />
          {tr('自动降噪')}
        </button>
        {open && toggle && (
          <button
            aria-label={tr('选择降噪算法')}
            title={tr('在模型与算法中对比并设置默认降噪')}
            onClick={() => open([], 'noise')}
          >
            <SlidersHorizontal size={14} />
          </button>
        )}
        {toggle && (
          <button aria-label={tr('对比降噪前后')} aria-pressed={beforeAfter} title={tr('对比降噪前后')} onClick={toggle}>
            {beforeAfter ? <EyeOff size={14} /> : <Eye size={14} />}
          </button>
        )}
        {reset(
          {
            value: v,
            onChange: (next, title) => {
              clearMode()
              delete next.blotches
              onChange(next, title)
            },
          },
          noiseKeys,
          '降噪',
        )}
      </div>
      {fbdd && (
        <label className="ac-choice" title={tr('仅适用于拜耳阵列。改变此项会重新解码原片。')}>
          {tr('RAW 降噪')}
          <select
            aria-label={tr('RAW 降噪')}
            value={v.fbdd}
            onChange={(e) => onChange({ ...v, fbdd: Number(e.target.value) }, 'RAW 降噪')}
          >
            <option value={0}>{tr('关闭')}</option>
            <option value={1}>{tr('轻度 · 解码时')}</option>
            <option value={2}>{tr('强力 · 解码时')}</option>
          </select>
        </label>
      )}
      {raw && !fbdd && <small>{tr('此传感器不适用拜耳降噪，可用下方工具处理。')}</small>}
      <div className="repair-modes ac-method" role="group" aria-label={tr('降噪方式')}>
        <button
          type="button"
          disabled={props.estimating}
          aria-pressed={now === 'classic'}
          onClick={() => changeMode('classic')}
        >
          {tr('经典')}
        </button>
        <button
          type="button"
          disabled={props.tooLarge}
          aria-pressed={now === 'ai'}
          onClick={() => changeMode('ai')}
        >
          {tr('AI 降噪')}
        </button>
        <button
          type="button"
          disabled={props.tooLarge || props.estimating}
          aria-pressed={now === 'hybrid'}
          onClick={() => changeMode('hybrid')}
        >
          {tr('混合')}
        </button>
      </div>
      {props.tooLarge ? (
        <small>{tr('超过 6400 万像素或长边 12000 px，可用经典降噪。')}</small>
      ) : !hasAI ? (
        <small>{tr('经典降噪可直接使用。点击 AI 降噪可选择下载模型。')}</small>
      ) : null}
      {now !== 'classic' && (
        <>
          <div className="ac-neural">{row(controls, 'neural', 'AI 强度')}</div>
          <div className="effect-ab">
            <span>
              {!v.neural
                ? tr('调节强度或点自动降噪开始处理')
                : now === 'hybrid'
                  ? tr('先用 AI，再微调亮度与颜色')
                  : tr('建议按 100% 查看纹理')}
            </span>
            {props.onClassic && v.neural > 0 && (
              <button
                type="button"
                aria-label={tr('降噪与经典对比')}
                aria-pressed={props.comparing}
                onClick={() => props.onClassic?.(!props.comparing)}
              >
                <Columns2 size={13} />
                {props.comparing ? tr('退出对比') : tr('与经典对比')}
              </button>
            )}
          </div>
          {v.neural > 0 && !!v.model && !installed(v.model) && (
            <button className="ac-install" type="button" onClick={() => open?.([v.model!])}>
              {tr('补装这张照片用过的模型')}
            </button>
          )}
        </>
      )}
      {now !== 'ai' && (
        <>
          <div className="ac-lane">
            {row(controls, 'luminance')}
            {row(props, 'luminanceDetail', '细节')}
            {row(props, 'luminanceContrast', '对比度')}
          </div>
          <div className="ac-lane">
            {row(controls, 'colorNoise')}
            {row(props, 'colorDetail', '细节')}
            {row(props, 'colorSmoothness', '平滑度')}
            <Slider
              name="减少彩斑"
              value={v.blotches ?? 0}
              min={0}
              max={100}
              onDrag={(blotches) => controls.onChange({ ...controls.value, blotches })}
              onCommit={(blotches) => controls.onChange({ ...controls.value, blotches }, '减少彩斑')}
            />
          </div>
        </>
      )}
      <div className="ac-line">
        <strong>{tr('锐化')}</strong>
        {previewEdges && (
          <button onClick={() => previewEdges(!edges)} aria-pressed={edges} title={tr('白色区域应用锐化')}>
            {tr('查看蒙版')}
          </button>
        )}
        {reset(props, detailKeys, '锐化')}
      </div>
      {row(props, 'amount', '数量')}
      {row(props, 'radius', '半径')}
      {row(props, 'sharpenDetail', '细节')}
      {row(props, 'masking', '蒙版')}
      {props.legacySharpness}
      <Slider
        name="亮部细节"
        value={v.brightDetail ?? 0}
        min={0}
        max={100}
        onDrag={(brightDetail) => onChange({ ...v, brightDetail })}
        onCommit={(brightDetail) => onChange({ ...v, brightDetail }, '亮部细节')}
      />
      <small>
        {edges
          ? tr('白色区域应用锐化，黑色区域受保护。')
          : v.brightDetail
            ? tr('按 100% 查看浅色衣料和花瓣的层次。纯白区域没有可增强的纹理。')
            : tr('建议按 100% 检查亮度颗粒、彩色斑点和边缘。')}
      </small>
    </section>
  )
}
