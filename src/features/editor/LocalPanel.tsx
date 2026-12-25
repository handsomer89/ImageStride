import { Eye, EyeOff, FlipHorizontal2, RotateCcw } from 'lucide-react'
import { Fold, Slider } from './Adjust'
import { localDefaults, type LocalAdjust } from '../../engine/localAdjust'
import './local.css'

type Props = {
  value?: LocalAdjust
  onChange: (value: LocalAdjust | undefined, commit: boolean) => void
  overlay: boolean
  onOverlay: (value: boolean) => void
}
const choices = [
  ['radial', '径向渐变'],
  ['linear', '线性渐变'],
  ['luminance', '亮度范围'],
] as const
type Numeric = Exclude<keyof LocalAdjust, 'kind' | 'invert'>

export default function LocalPanel({ value, onChange, overlay, onOverlay }: Props) {
  const p = value ?? localDefaults
  const adjusted = !!(p.exposure || p.temp || p.saturation)
  function update(key: Numeric, v: number, done: boolean) {
    const next = { ...p, [key]: v }
    if (key === 'low') next.high = Math.max(next.high, v)
    if (key === 'high') next.low = Math.min(next.low, v)
    onChange(next, done)
  }
  function slider(key: Numeric, name: string, min = 0, max = 100, step = 1, bg = '') {
    return (
      <Slider
        key={key}
        name={name}
        min={min}
        max={max}
        step={step}
        bg={bg}
        value={p[key]}
        reset={localDefaults[key]}
        onDrag={(v) => update(key, v, false)}
        onCommit={(v) => update(key, v, true)}
      />
    )
  }
  function choose(kind: LocalAdjust['kind']) {
    if (!adjusted && !overlay) onOverlay(true)
    if (!value || kind !== p.kind) onChange({ ...p, kind }, true)
  }
  return (
    <div className="local-panel">
      <div className="panel-title">
        局部调色
        <button
          title="重置局部调色"
          aria-label="重置局部调色"
          disabled={!value && !overlay}
          onClick={() => {
            onOverlay(false)
            if (value) onChange(undefined, true)
          }}
        >
          <RotateCcw size={15} />
        </button>
      </div>
      <div className="local-kinds" role="group" aria-label="蒙版类型">
        {choices.map(([kind, name]) => (
          <button key={kind} aria-pressed={kind === p.kind} onClick={() => choose(kind)}>
            <span aria-hidden className={'local-symbol ' + kind} />
            {name}
          </button>
        ))}
      </div>
      <div className="local-actions">
        <button aria-pressed={overlay} onClick={() => onOverlay(!overlay)} title="只在画布上显示红色选区">
          {overlay ? <Eye size={15} /> : <EyeOff size={15} />}显示蒙版
        </button>
        <button aria-pressed={p.invert} onClick={() => onChange({ ...p, invert: !p.invert }, true)}>
          <FlipHorizontal2 size={15} />
          反选
        </button>
      </div>
      <Fold
        title="局部调整"
        actions={
          <button
            className="reset"
            aria-label="仅重置局部参数"
            title="保留蒙版，重置调色参数"
            disabled={!adjusted}
            onClick={() => onChange({ ...p, exposure: 0, temp: 0, saturation: 0 }, true)}
          >
            <RotateCcw size={13} />
          </button>
        }
      >
        {slider('exposure', '曝光', -5, 5, 0.01)}
        {slider('temp', '色温', -100, 100, 1, 'linear-gradient(90deg,#6099ff,#ceb9b2,#f2cb52)')}
        {slider('saturation', '饱和度', -100, 100, 1, 'linear-gradient(90deg,#777,#a98891,#f26f67)')}
      </Fold>
      <Fold title="选区范围">
        {p.kind === 'radial' && (
          <>
            {slider('x', '水平位置')}
            {slider('y', '垂直位置')}
            {slider('rx', '水平半径', 1)}
            {slider('ry', '垂直半径', 1)}
          </>
        )}
        {p.kind === 'linear' && slider('x', '渐变位置')}
        {p.kind !== 'luminance' && slider('angle', '角度 °', -180, 180)}
        {p.kind === 'luminance' && (
          <>
            <div className="local-tones" aria-hidden>
              <div style={{ left: p.low + '%', right: 100 - p.high + '%' }} />
            </div>
            {slider('low', '亮度下限')}
            {slider('high', '亮度上限')}
          </>
        )}
        {slider('feather', '羽化')}
      </Fold>
      <p className="muted-note">
        {p.kind === 'radial' && '位置与半径按原图宽高的百分比计算，羽化从椭圆边缘向内过渡。'}
        {p.kind === 'linear' && '0° 从左往右增强，90° 从上往下增强。羽化控制过渡宽度。'}
        {p.kind === 'luminance' && '亮度从 0 到 100 对应由黑到白。羽化使选区向相邻影调平滑过渡。'}
        {overlay && '红色标记仅供预览。'}
      </p>
    </div>
  )
}
