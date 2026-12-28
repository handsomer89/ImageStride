import { tr } from '../../i18n/index'
import { useMemo, useRef, useState, type PointerEvent } from 'react'
import { WandSparkles } from 'lucide-react'
import {
  channels,
  defaultFinish,
  hasLevel,
  type Level,
  type Channel,
  type FinishSettings,
} from '../../engine/finishing/settings.ts'
import { autoLevels, levelHistogram, midpoint, moveLevel } from '../../engine/finishing/levels.ts'
import { levelValue } from '../../engine/finishing/tables.ts'
import { Control, Reset, type Block } from './Controls'

const labels = { rgb: 'RGB', red: '红', green: '绿', blue: '蓝' }
const colors = { rgb: '#c5cad5', red: '#f47f77', green: '#6fd69d', blue: '#84abff' }
const neutral = defaultFinish().levels.rgb
const handles = ['black', 'gamma', 'white'] as const
const titles = { black: '输入黑场', gamma: '中间调', white: '输入白场' }
const dots = { black: '#18191c', gamma: '#999b9e', white: '#f5f6fb' }

function histogram(image: HTMLCanvasElement, k: Channel) {
  const thumb = document.createElement('canvas')
  const factor = Math.min(1, 460 / Math.max(image.width, image.height))
  thumb.width = Math.max(1, Math.round(image.width * factor))
  thumb.height = Math.max(1, Math.round(image.height * factor))
  const ctx = thumb.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(image, 0, 0, thumb.width, thumb.height)
  const bins = levelHistogram(ctx.getImageData(0, 0, thumb.width, thumb.height), k)
  const peak = Math.max(1, ...bins)
  let path = 'M0,74'
  for (let i = 0; i < 256; i++) {
    const y = 74 - 69 * Math.sqrt(bins[i] / peak)
    path += ' L' + i + ',' + y.toFixed(1)
  }
  return { bins, path: path + ' L255,74 Z' }
}

function LevelChart({ value, channel, path, onChange }: Block<Level> & { channel: Channel; path: string }) {
  const drag = useRef<{ id: number; field: (typeof handles)[number]; base: Level; last: Level } | undefined>(
    undefined,
  )
  const positions = { black: value.black, gamma: midpoint(value), white: value.white }
  const curve = useMemo(() => {
    let line = ''
    for (let i = 0; i < 256; i++) {
      line += (i ? ' L' : 'M') + i + ',' + (73 - (72 * levelValue(i, value)) / 255).toFixed(2)
    }
    return line
  }, [value])
  function xOf(evt: PointerEvent) {
    const rect = evt.currentTarget.getBoundingClientRect()
    return ((evt.clientX - rect.left) * 255) / rect.width
  }
  function move(evt: PointerEvent) {
    const active = drag.current
    if (!active || evt.pointerId !== active.id) return
    active.last = moveLevel(active.base, active.field, xOf(evt))
    onChange(active.last)
  }
  return (
    <div
      className="fin-chart"
      title={tr('当前预览直方图 · 拖动黑、灰、白标记调整输入色阶')}
      onPointerDown={(evt) => {
        if (!evt.isPrimary || evt.button !== 0) return
        const x = xOf(evt)
        const field = handles.reduce((a, b) =>
          Math.abs(x - positions[a]) <= Math.abs(x - positions[b]) ? a : b,
        )
        drag.current = { id: evt.pointerId, field, base: value, last: value }
        evt.currentTarget.setPointerCapture(evt.pointerId)
        move(evt)
      }}
      onPointerMove={move}
      onPointerUp={move}
      onLostPointerCapture={(evt) => {
        const active = drag.current
        if (!active || active.id !== evt.pointerId) return
        drag.current = undefined
        onChange(active.last, labels[channel] + ' ' + titles[active.field])
      }}
    >
      <svg
        viewBox="0 0 255 75"
        role="img"
        aria-label={tr('{0} 预览直方图和色阶映射', tr(labels[channel]))}
        preserveAspectRatio="none"
      >
        {[64, 128, 192].map((x) => (
          <line key={x} x1={x} x2={x} y2="75" stroke="#ffffff1c" />
        ))}
        <path d={path} fill={colors[channel]} opacity=".58" />
        <path d={curve} stroke={colors[channel]} strokeWidth="1.3" fill="none" />
        {handles.map((k) => (
          <line
            key={k}
            x1={positions[k]}
            x2={positions[k]}
            y2="75"
            stroke="#ffffff66"
            strokeDasharray="2 2"
          />
        ))}
      </svg>
      {handles.map((k) => (
        <i style={{ left: (100 * positions[k]) / 255 + '%', background: dots[k] }} key={k} />
      ))}
    </div>
  )
}

export default function Levels({
  value,
  image,
  onChange,
}: Block<FinishSettings['levels']> & { image: HTMLCanvasElement }) {
  const [channel, set] = useState<Channel>('rgb')
  const selected = value[channel]
  const { bins, path } = useMemo(() => histogram(image, channel), [image, channel])
  const auto = autoLevels(bins, selected)
  const update = (v: Level, title?: string) => onChange({ ...value, [channel]: v }, title)
  function slider(k: keyof Level, name: string, min: number, max: number, bg?: string) {
    return (
      <Control
        name={name}
        full={labels[channel] + ' ' + name}
        accessibleName={tr(labels[channel]) + ' ' + tr(name)}
        min={min}
        max={max}
        value={selected[k]}
        step={k === 'gamma' ? 0.01 : 1}
        reset={neutral[k]}
        bg={bg}
        update={(n, title) =>
          update(k === 'black' || k === 'white' ? moveLevel(selected, k, n) : { ...selected, [k]: n }, title)
        }
      />
    )
  }
  return (
    <>
      <div className="fin-row">
        <div className="fin-segment" role="group" aria-label={tr('色阶通道')}>
          {channels.map((k) => (
            <button
              key={k}
              type="button"
              aria-label={tr('{0}色阶', tr(labels[k]))}
              aria-pressed={channel === k}
              style={{ color: colors[k] }}
              onClick={() => set(k)}
            >
              {tr(labels[k])}
              {hasLevel(value[k]) && <i />}
            </button>
          ))}
        </div>
        <button
          title={tr('按当前预览自动估计输入黑白场，两端各忽略 0.3%')}
          type="button"
          aria-label={tr('自动色阶')}
          className="fin-auto"
          disabled={!auto}
          onClick={() => auto && update(auto, '自动色阶 · ' + labels[channel])}
        >
          <WandSparkles size={13} />
          {tr('自动')}
        </button>
        <Reset
          title={tr('{0}色阶', tr(labels[channel]))}
          active={hasLevel(selected)}
          onClick={() => update(neutral, '重置' + labels[channel] + '色阶')}
        />
      </div>
      <LevelChart value={selected} channel={channel} path={path} onChange={update} />
      {slider('black', '输入黑场', 0, 254)}
      {slider('gamma', '伽马', 0.1, 9.99, 'linear-gradient(90deg,#4a4b51,#d8dae1)')}
      {slider('white', '输入白场', 1, 255, 'linear-gradient(90deg,#57595e,#f1f2f5)')}
      <div
        className="fin-ramp"
        aria-hidden="true"
        style={{
          background:
            'linear-gradient(90deg,rgb(' +
            selected.outputBlack +
            ' ' +
            selected.outputBlack +
            ' ' +
            selected.outputBlack +
            '),rgb(' +
            selected.outputWhite +
            ' ' +
            selected.outputWhite +
            ' ' +
            selected.outputWhite +
            '))',
        }}
      />
      {slider('outputBlack', '输出黑场', 0, 255)}
      {slider('outputWhite', '输出白场', 0, 255)}
    </>
  )
}
