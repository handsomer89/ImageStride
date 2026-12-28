import { tr } from '../../i18n/index'
import { useRef, useState, type PointerEvent } from 'react'
import {
  defaultFinish,
  hasWheel,
  zones,
  type Zone,
  type Wheel,
  type FinishSettings,
} from '../../engine/finishing/settings.ts'
import { Control, Reset, type Block } from './Controls'

const names = { shadows: '阴影', midtones: '中间调', highlights: '高光', global: '全局' }
const spectrum = 'linear-gradient(90deg,#f0716c,#ebc75d,#77d35a,#54cdc9,#688eff,#de67dc,#f0716c)'
const neutral = defaultFinish().grade
const clamp = (n: number) => Math.max(0, Math.min(100, n))

function GradeWheel({ zone, value, choose, onChange }: Block<Wheel> & { zone: Zone; choose: () => void }) {
  const drag = useRef<{ id: number; start: Wheel; last: Wheel } | null>(null)
  const theta = (value.hue * Math.PI) / 180
  const left = 50 + 0.5 * value.saturation * Math.cos(theta)
  const top = 50 - 0.5 * value.saturation * Math.sin(theta)
  function move(evt: PointerEvent) {
    const active = drag.current
    if (!active || active.id !== evt.pointerId) return
    const rect = evt.currentTarget.getBoundingClientRect()
    const x = (2 * (evt.clientX - rect.left)) / rect.width - 1
    const y = 1 - (2 * (evt.clientY - rect.top)) / rect.height
    const saturation = clamp(Math.round(Math.hypot(x, y) * 100))
    const hue = (Math.round((Math.atan2(y, x) * 180) / Math.PI) + 360) % 360
    active.last = {
      ...active.start,
      hue: saturation < 2 || evt.shiftKey ? active.start.hue : hue,
      saturation: (evt.ctrlKey || evt.metaKey) ? active.start.saturation : saturation,
    }
    onChange(active.last)
  }
  const label = names[zone] + '色轮'
  const wheelLabel = tr('{0}色轮', tr(names[zone]))
  return (
    <button
      type="button"
      className="fin-wheel"
      aria-label={wheelLabel}
      aria-description={
        tr('色相 {0}°，饱和度 {1}，左右键调色相，上下键调饱和度', value.hue, value.saturation)
      }
      title={tr('{0} · 拖动选色，Shift 固定色相，Ctrl 固定饱和度', wheelLabel)}
      onFocus={choose}
      onPointerDown={(evt) => {
        if (evt.button !== 0 || !evt.isPrimary) return
        choose()
        drag.current = { id: evt.pointerId, start: value, last: value }
        evt.currentTarget.setPointerCapture(evt.pointerId)
        move(evt)
      }}
      onPointerMove={move}
      onPointerUp={move}
      onLostPointerCapture={(evt) => {
        const active = drag.current
        if (!active || active.id !== evt.pointerId) return
        drag.current = null
        onChange(active.last, label)
      }}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 10 : 1
        const side = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
        const vertical = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0
        if (!side && !vertical) return
        event.preventDefault()
        event.stopPropagation()
        onChange(
          {
            ...value,
            hue: side ? (value.hue + step * side + 360) % 360 : value.hue,
            saturation: clamp(value.saturation + vertical * step),
          },
          label,
        )
      }}
    >
      <span
        className="fin-vector"
        style={{ width: value.saturation / 2 + '%', transform: 'rotate(' + -value.hue + 'deg)' }}
      />
      <i
        className="fin-wheel-point"
        style={{
          left: left + '%',
          top: top + '%',
          background: 'hsl(' + value.hue + ' ' + value.saturation + '% 64%)',
        }}
      />
    </button>
  )
}
export default function Grading({ value, onChange }: Block<FinishSettings['grade']>) {
  const [zone, choose] = useState<Zone>('midtones')
  const wheel = value[zone]
  const update = (key: Zone, next: Wheel, title?: string) => onChange({ ...value, [key]: next }, title)
  function slider(key: keyof Wheel, name: string, min: number, max: number, bg: string) {
    return (
      <Control
        name={name}
        full={names[zone] + '分级' + name}
        accessibleName={tr('{0}分级{1}', tr(names[zone]), tr(name))}
        min={min}
        max={max}
        bg={bg}
        reset={neutral[zone][key]}
        value={wheel[key]}
        update={(n, title) => update(zone, { ...wheel, [key]: n }, title)}
      />
    )
  }
  return (
    <>
      <div className="fin-row">
        <div className="fin-segment" role="group" aria-label={tr('颜色分级范围')}>
          {zones.map((k) => (
            <button
              type="button"
              aria-label={tr('分级{0}', tr(names[k]))}
              aria-pressed={zone === k}
              key={k}
              onClick={() => choose(k)}
            >
              {tr(names[k])}
              {hasWheel(value[k]) && <i />}
            </button>
          ))}
        </div>
        <Reset
          title={tr('{0}色轮', tr(names[zone]))}
          active={hasWheel(wheel)}
          onClick={() => update(zone, neutral[zone], '重置' + names[zone] + '色轮')}
        />
      </div>
      <div className={'fin-wheels' + (zone === 'global' ? ' fin-overall' : '')}>
        {zones
          .filter((k) => (k === 'global') === (zone === 'global'))
          .map((k) => (
            <div className={zone === k ? 'fin-current' : ''} key={k}>
              <GradeWheel
                value={value[k]}
                zone={k}
                choose={() => choose(k)}
                onChange={(v, title) => update(k, v, title)}
              />
              <span>{tr(names[k])}</span>
            </div>
          ))}
      </div>
      {slider('hue', '色相', 0, 360, spectrum)}
      {slider('saturation', '饱和度', 0, 100, 'linear-gradient(90deg,#888,hsl(' + wheel.hue + ' 82% 65%))')}
      {slider('luminance', '明度', -100, 100, 'linear-gradient(90deg,#434448,#f2f3f5)')}
      {zone !== 'global' && (
        <div className="fin-separated">
          <Control
            name="混合"
            full="分级混合"
            min={0}
            value={value.blend}
            reset={50}
            update={(n, title) => onChange({ ...value, blend: n }, title)}
          />
          <Control
            name="平衡"
            full="分级平衡"
            value={value.balance}
            update={(n, title) => onChange({ ...value, balance: n }, title)}
          />
        </div>
      )}
      <p className="fin-note">{tr('拖动选色，Shift 锁定色相，Ctrl 锁定饱和度。')}</p>
    </>
  )
}
