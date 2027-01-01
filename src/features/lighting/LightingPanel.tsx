import { tr } from '../../i18n/index'
import { useState } from 'react'
import {
  Box,
  Copy,
  Columns2,
  SlidersHorizontal,
  Eye,
  EyeOff,
  Plus,
  RefreshCcw,
  RotateCcw,
  Sparkles,
  SquareDashedMousePointer,
  Trash2,
} from 'lucide-react'
import type { Edit } from '../../core/model'
import {
  lightKinds,
  lightingPreset,
  studioPresets,
  studioPreset,
  lightPreset,
  withShadowBase,
  lightingConfig,
  lightingNeeds,
  placeLight,
  targets,
  maxLights,
  type LightingEdit,
  type LightingSettings,
  type Light,
  type LightKind,
  type LightTarget,
} from '../../engine/lighting'
import type { Generate, Progress } from '../../engine/portrait/learned'
import { Fold, Slider } from '../editor/Adjust'
import { Compass, LightMap } from './LightMap'
import './lighting.css'

type PhotoEdit = Edit & { lighting?: LightingEdit }
type Props = {
  edit: PhotoEdit
  base: PhotoEdit
  original: HTMLCanvasElement
  onChange: (edit: PhotoEdit, title?: string) => void
  generate: Generate
  prepare: (settings: LightingSettings, report: Progress, refresh?: boolean) => Promise<PhotoEdit>
  depthAvailable: boolean
  matteAvailable?: boolean
  facesAvailable?: boolean
  settings: () => void
  openModels: (kind: 'depth' | 'matte' | 'faces') => void
  compare: boolean
  onCompare: (on: boolean) => void
  placing?: number | null
  onPlace?: (index: number | null) => void
}

export const lightNames: Record<LightKind, string> = {
  natural: '自然光',
  fill: '补光',
  flash: '闪光灯',
  soften: '柔化阴影',
  spot: '聚光',
  window: '窗影',
  beam: '束光',
  rim: '轮廓光',
}
const targetNames: Record<LightTarget, string> = {
  full: '全图',
  subject: '人物',
  background: '背景',
  faces: '面部',
}
const tips: Record<LightKind, string> = {
  natural: '大面积定向光，适合室内或平光人像',
  fill: '抬升低光区域，适合逆光照片',
  flash: '局部高亮，随距离衰减',
  soften: '缓和现有阴影，保留原图细节',
  spot: '集中照亮选定区域',
  window: '投射四格窗影，随光向旋转',
  beam: '投射一条窄光带',
  rim: '提亮光源一侧的轮廓，配合深度或人物蒙版效果更好',
}
const colours = ['#ffffff', '#ffe2ae', '#ff9851', '#ff719e', '#a783ff', '#55a9ff', '#68ebde']

// The contact sheet shows the same portrait across all setups. Only the
// actual editor preview and the lamp position map use the current photo.
type Example = LightKind | (typeof studioPresets)[number]['name']
const examples: Record<Example, number> = {
  natural: 0, fill: 1, flash: 2, soften: 3,
  spot: 4, window: 5, beam: 6, rim: 7,
  侧光塑形: 8, 柔光人像: 9, 暖阳逆光: 10, 冷暖双灯: 11,
}

function LightExample({ kind }: { kind: Example }) {
  const index = examples[kind]
  const backgroundPosition = ((index % 4) * 100) / 3 + '% ' + Math.floor(index / 4) * 50 + '%'
  return (
    <span className="il-example" aria-hidden="true">
      <span style={{ backgroundPosition }} />
    </span>
  )
}

export default function LightingPanel({
  edit,
  base,
  original,
  onChange,
  generate,
  prepare,
  depthAvailable,
  matteAvailable = true,
  facesAvailable = true,
  openModels,
  settings: chooseAlgorithm,
  compare,
  onCompare,
  placing = null,
  onPlace,
}: Props) {
  const value = edit.lighting
  const [choice, pick] = useState(0)
  const [depthMode, setDepthMode] = useState<boolean>()
  const [multiple, showMultiple] = useState(false)
  const selected = Math.min(placing ?? choice, Math.max(0, (value?.lights.length ?? 1) - 1))
  const lamp = value?.lights[selected]
  const defaults = lamp && lightPreset(lamp.kind)
  const useDepth = value?.useDepth ?? depthMode ?? depthAvailable
  const depth = useDepth ? value?.depth : undefined

  function change(settings: LightingSettings, title?: string, refresh = false) {
    const needs = lightingNeeds(settings)
    const saved = base.lighting
    const wantDepth = needs.depth && (!saved?.depth || refresh)
    const wantMatte = needs.matte && !saved?.matte
    const wantFaces = needs.faces && !base.portrait?.landmarks.faces.length
    if (wantDepth && !depthAvailable) return openModels('depth')
    if (wantMatte && !matteAvailable) return openModels('matte')
    if (wantFaces && !facesAvailable) return openModels('faces')
    if (wantDepth || wantMatte || wantFaces) {
      if (title) void generate(title, (report) => prepare(lightingConfig(settings), report, refresh))
      return
    }
    onChange({ ...base, lighting: { ...saved, ...settings } }, title)
  }
  function select(i: number) {
    pick(i)
    if (placing !== null) onPlace?.(i)
  }
  function update(patch: Partial<Light>, title?: string) {
    if (!value || !lamp) return
    const current = patch.shadows === undefined ? lamp : withShadowBase(lamp)
    change(
      { ...value, lights: value.lights.map((light, i) => (i === selected ? { ...current, ...patch } : light)) },
      title,
    )
  }
  function choose(kind: LightKind) {
    const preset = lightingPreset(kind, useDepth)
    if (!value || !lamp) {
      pick(0)
      change(preset, lightNames[kind])
    } else {
      const lights = value.lights.map((l, i) =>
        i === selected ? { ...lightPreset(kind), target: l.target, x: l.x, y: l.y } : l,
      )
      change(
        {
          ...value,
          enabled: true,
          lights,
          strength: value.lights.length === 1 ? preset.strength : value.strength,
        },
        lightNames[kind],
      )
    }
  }
  function group(i: number) {
    const preset = studioPreset(i, useDepth)
    const target = lamp?.target ?? 'full'
    onPlace?.(null)
    pick(0)
    change(
      { ...preset, lights: preset.lights.map((l) => ({ ...l, target })) },
      '棚拍布光 · ' + studioPresets[i].name,
    )
  }
  function depthSelect(active: boolean) {
    if (active && !depthAvailable && !value?.depth) return openModels('depth')
    setDepthMode(active)
    if (value) change({ ...value, useDepth: active }, active ? '深度重建' : '常规打光')
    else if (active) change(lightingPreset('natural', true), '深度重建')
  }
  function reset() {
    onPlace?.(null)
    pick(0)
    setDepthMode(undefined)
    onChange({ ...base, lighting: undefined }, '重置光影')
  }
  function add(copy: boolean) {
    if (!value || !lamp || value.lights.length >= maxLights) return
    const extra = copy
      ? { ...lamp, x: Math.min(1, Math.max(0, lamp.x + (lamp.x > 0.85 ? -0.09 : 0.09))) }
      : lightPreset('fill', {
          intensity: 40,
          angle: -28,
          elevation: 42,
          x: 0.65,
          y: 0.46,
          target: lamp.target,
        })
    select(value.lights.length)
    showMultiple(false)
    change({ ...value, enabled: true, lights: [...value.lights, extra] }, copy ? '复制灯光' : '添加灯光')
  }
  function remove() {
    if (!value) return
    if (value.lights.length === 1) return reset()
    const lights = value.lights.filter((_, i) => i !== selected)
    onPlace?.(null)
    pick(Math.min(selected, lights.length - 1))
    change({ ...value, lights }, '删除灯光')
  }
  function previewReset() {
    onChange(base, '取消移动')
  }
  function control(
    key: 'intensity' | 'angle' | 'elevation' | 'radius' | 'softness' | 'shadows' | 'temperature',
    name: string,
    min = 0,
    max = 100,
    bg = '',
  ) {
    if (!lamp || !defaults) return null
    return (
      <Slider
        name={name}
        value={lamp[key]}
        reset={defaults[key]}
        min={min}
        max={max}
        bg={bg}
        onDrag={(n) => update({ [key]: n })}
        onCommit={(n) => update({ [key]: n }, name)}
      />
    )
  }
  function global(key: 'strength' | 'highlights' | 'relief', name: string, defaultValue: number) {
    if (!value) return null
    return (
      <Slider
        name={name}
        value={value[key]}
        reset={defaultValue}
        onDrag={(n) => change({ ...value, [key]: n })}
        onCommit={(n) => change({ ...value, [key]: n }, name)}
      />
    )
  }
  return (
    <div className="il-panel">
      <div className="panel-title">
        {tr('光影重塑')}
        <div className="il-actions">
          <button aria-label={tr('选择光影算法')} title={tr('在模型与算法中对比深度')} onClick={chooseAlgorithm}>
            <SlidersHorizontal size={14} />
          </button>
          <button
            aria-label={tr('启用光影')}
            aria-pressed={!!value?.enabled}
            disabled={!value}
            title={value?.enabled ? tr('隐藏光影') : tr('显示光影')}
            onClick={() =>
              value && change({ ...value, enabled: !value.enabled }, value.enabled ? '隐藏光影' : '显示光影')
            }
          >
            {value?.enabled ? <Eye size={16} /> : <EyeOff size={16} />}
          </button>
          <button disabled={!value} aria-label={tr('重置光影')} title={tr('移除当前照片的所有灯光')} onClick={reset}>
            <RotateCcw size={15} />
          </button>
        </div>
      </div>
      <div className="il-presets">
        <div className="il-toggle" role="group" aria-label={tr('打光方式')}>
          <button aria-pressed={!useDepth} onClick={() => depthSelect(false)}>
            {tr('经典打光')}
          </button>
          <button
            aria-pressed={useDepth}
            onClick={() => depthSelect(true)}
            title={depthAvailable || value?.depth ? tr('用单目深度估算表面朝向与投影') : tr('打开模型中心')}
          >
            {depthAvailable || value?.depth ? <Sparkles size={13} /> : <Box size={13} />}
            {tr('AI 深度重建')}
          </button>
        </div>
        {value?.useDepth && value.enabled && depth && (
          <div className="effect-ab">
            <span>{tr('同一灯位与亮度')}</span>
            <button aria-pressed={compare} aria-label={tr('打光与经典对比')} onClick={() => onCompare(!compare)}>
              <Columns2 size={13} />
              {compare ? tr('退出对比') : tr('与经典对比')}
            </button>
          </div>
        )}
        <div className="il-tabs">
          <button aria-pressed={!multiple} onClick={() => showMultiple(false)}>
            {tr('单灯')}
          </button>
          <button aria-pressed={multiple} onClick={() => showMultiple(true)}>
            {tr('棚拍布光')}
          </button>
          {depth && (
            <button
              className="il-rebuild"
              title={tr('从原片重新计算深度')}
              onClick={() => value && change(value, '重新计算深度', true)}
            >
              <RefreshCcw size={12} />
              {tr('重算深度')}
            </button>
          )}
        </div>
        <div className="il-templates">
          {multiple
            ? studioPresets.map((p, i) => (
                <button key={p.name} onClick={() => group(i)} title={tr(p.hint)}>
                  <LightExample kind={p.name} />
                  <span>{tr(p.name)}</span>
                </button>
              ))
            : lightKinds.map((k) => (
                <button key={k} aria-pressed={lamp?.kind === k} onClick={() => choose(k)} title={tr(tips[k])}>
                  <LightExample kind={k} />
                  <span>{tr(lightNames[k])}</span>
                </button>
              ))}
        </div>
        {value && !value.enabled && <p className="il-muted">{tr('光影已隐藏，点击上方眼睛恢复。')}</p>}
      </div>
      {value && lamp && (
        <>
          <div className="il-settings">
            {global('strength', '光影程度', lamp.kind === 'soften' ? 100 : 70)}
            {global('highlights', '高光保护', 100)}
            {value.useDepth && global('relief', '立体程度', 62)}
          </div>
          <div className="il-row">
            <div role="group" aria-label={tr('选择灯光')}>
              {value.lights.map((light, i) => (
                <button
                  key={i}
                  title={tr('灯光 {0} · {1}', (i + 1), tr(lightNames[light.kind]))}
                  aria-label={tr('灯光 {0}', (i + 1))}
                  aria-pressed={i === selected}
                  className={light.enabled ? '' : 'muted'}
                  onClick={() => select(i)}
                >
                  {i + 1}
                </button>
              ))}
              <button
                title={tr('添加灯光')}
                aria-label={tr('添加灯光')}
                disabled={value.lights.length >= maxLights}
                onClick={() => add(false)}
              >
                <Plus size={14} />
              </button>
            </div>
            <div className="il-actions">
              <button
                aria-label={tr('启用当前灯光')}
                aria-pressed={lamp.enabled}
                title={lamp.enabled ? tr('关闭此灯') : tr('打开此灯')}
                onClick={() => update({ enabled: !lamp.enabled }, lamp.enabled ? '关闭灯光' : '打开灯光')}
              >
                {lamp.enabled ? <Eye size={15} /> : <EyeOff size={15} />}
              </button>
              <button
                title={tr('复制当前灯光')}
                aria-label={tr('复制灯光')}
                disabled={value.lights.length >= maxLights}
                onClick={() => add(true)}
              >
                <Copy size={14} />
              </button>
              <button
                title={tr('重置当前灯光')}
                aria-label={tr('重置当前灯光')}
                onClick={() => update({ ...lightPreset(lamp.kind), target: lamp.target }, '重置当前灯光')}
              >
                <RotateCcw size={14} />
              </button>
              <button title={tr('删除当前灯光')} aria-label={tr('删除灯光')} onClick={remove}>
                <Trash2 size={14} />
              </button>
            </div>
          </div>
          <div className="il-settings">
            <div className="il-toggle" role="group" aria-label={tr('灯光范围')}>
              {targets.map((scope) => (
                <button
                  key={scope}
                  aria-pressed={lamp.target === scope}
                  onClick={() => update({ target: scope }, '灯光范围 · ' + targetNames[scope])}
                >
                  {tr(targetNames[scope])}
                </button>
              ))}
            </div>
            <div className="il-name">
              <b>
                {tr(lightNames[lamp.kind])}
                {!lamp.enabled ? tr(' · 已关闭') : ''}
              </b>
              {onPlace && (
                <button
                  aria-pressed={placing !== null}
                  onClick={() => onPlace(placing === null ? selected : null)}
                >
                  <SquareDashedMousePointer size={14} />
                  {placing === null ? tr('画布定位') : tr('结束定位')}
                </button>
              )}
            </div>
            {control('intensity', '灯光强度', -100)}
            {lamp.kind !== 'soften' && (
              <div className="il-direction">
                <Compass
                  light={lamp}
                  adjust={(aim, done) => update(aim, done ? '光向' : undefined)}
                  cancel={previewReset}
                />
                <div>
                  {control('angle', '光线方向', -180, 180)}
                  {control('elevation', '光源高度', 0, 90)}
                </div>
              </div>
            )}
            {control('radius', '光斑大小', 5, 150)}
            {control('softness', '柔光程度')}
            {lamp.kind !== 'soften' && lamp.kind !== 'rim' && control('shadows', '阴影强度')}
            {control('temperature', '灯光色温', -100, 100, 'linear-gradient(90deg,#629df3,#e2dcce,#ffb157)')}
            <div className="il-colors">
              <input
                type="color"
                value={lamp.color}
                aria-label={tr('灯光颜色')}
                title={tr('自定义灯光颜色')}
                onChange={(e) => update({ color: e.target.value }, '灯光颜色')}
              />
              {colours.map((color) => (
                <button
                  key={color}
                  aria-label={tr('灯光色板 {0}', color)}
                  title={color}
                  aria-pressed={lamp.color === color}
                  style={{ background: color }}
                  onClick={() => update({ color }, '灯光颜色')}
                />
              ))}
            </div>
            {lamp.kind === 'rim' && !depth && lamp.target === 'full' && (
              <p>{tr('当前沿明暗边缘打光。可选人物范围或启用深度重建。')}</p>
            )}
          </div>
          <Fold title={depth ? '灯位与深度' : '灯位图'} closed={!!onPlace}>
            <LightMap
              original={original}
              value={value}
              selected={selected}
              select={select}
              cancel={previewReset}
              move={(i, x, y, done) => change(placeLight(value, i, x, y), done ? '移动灯光' : undefined)}
            />
          </Fold>
        </>
      )}
    </div>
  )
}
