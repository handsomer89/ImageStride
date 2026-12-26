import PresetFiles from './PresetFiles'
import { useEffect, useRef, useState, useMemo, type ReactNode, type CSSProperties } from 'react'
import {
  ChevronDown,
  ChevronRight,
  RotateCcw,
  WandSparkles,
  Check,
  Plus,
  UserRound,
  UsersRound,
} from 'lucide-react'
import { defaults, type Adjustments } from '../../engine/imaging'
import {
  activeValues,
  sameFace,
  blank,
  groups,
  labels,
  looks,
  scaledPreset,
  type Key,
  type Preset,
  type Edit,
} from '../../core/model'
import { colorNames, type Mixer } from '../../engine/mixer'
import { read, resize, pixelsCanvas, renderPixels } from '../../engine/render'
import type { Face } from '../../engine/faces'
import { histogram } from '../../engine/imaging'

export function Slider({
  name,
  value,
  accessibleName = name,
  onDrag,
  onCommit,
  min = 0,
  max = 100,
  step = 1,
  bg = '',
  reset = 0,
}: {
  name: string
  accessibleName?: string
  value: number
  onDrag: (v: number) => void
  onCommit: (v: number) => void
  min?: number
  max?: number
  step?: number
  bg?: string
  reset?: number
}) {
  const active = useRef(false)
  const [input, setInput] = useState<string | null>(null)
  const pct = (n: number) => ((n - min) / (max - min)) * 100
  const precision = step === 0.1 ? 1 : step < 1 ? 2 : 0
  const fmt = (v: number) => (v > 0 && min < 0 ? '+' : '') + v.toFixed(precision)
  const restored = useRef(false)
  return (
    <div className="slide-row">
      <label title="双击重置" onDoubleClick={() => onCommit(reset)}>
        {name}
      </label>
      <input
        type="range"
        aria-label={accessibleName}
        step={step}
        value={value}
        min={min}
        max={max}
        style={
          {
            '--lo': Math.min(pct(0), pct(value)) + '%',
            '--hi': Math.max(pct(0), pct(value)) + '%',
            background: bg || undefined,
          } as CSSProperties
        }
        onPointerDown={(e) => {
          active.current = true
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onChange={(e) => {
          const v = e.currentTarget.valueAsNumber
          if (active.current) onDrag(v)
          else onCommit(v)
        }}
        onLostPointerCapture={(e) => {
          if (active.current) onCommit(e.currentTarget.valueAsNumber)
          active.current = false
        }}
        onDoubleClick={() => onCommit(reset)}
      />
      <input
        className="numeric"
        aria-label={accessibleName + '数值'}
        value={input ?? fmt(value)}
        onFocus={(e) => {
          restored.current = false
          setInput(fmt(value))
          e.target.select()
        }}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            restored.current = true
            e.currentTarget.blur()
          }
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            // The blur may synchronously open the progress dialog. Do not
            // send the same key's activation to its focused Cancel button.
            e.preventDefault()
            e.stopPropagation()
            e.currentTarget.blur()
          }
        }}
        onBlur={() => {
          const n = Number(input)
          if (!restored.current && input?.trim() && Number.isFinite(n) && value !== n)
            onCommit(Number(Math.max(min, Math.min(max, n)).toFixed(precision)))
          setInput(null)
        }}
      />
    </div>
  )
}

export function Fold({
  title,
  children,
  actions,
  closed = false,
}: {
  title: string
  children: ReactNode
  actions?: ReactNode
  closed?: boolean
}) {
  const [open, setOpen] = useState(!closed)
  return (
    <section className="fold">
      <div className="fold-header">
        <button onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          {title}
        </button>
        {actions}
      </div>
      {open && <div className="fold-body">{children}</div>}
    </section>
  )
}

export function Histogram({ image }: { image: HTMLCanvasElement }) {
  const d = useMemo(() => {
    const series = histogram(read(resize(image, 420)))
    const peak = Math.max(
      1,
      ...series
        .flat()
        .sort((a, b) => b - a)
        .slice(4, 5),
    )
    return series.map((line) => {
      let path = 'M0,80'
      line.forEach((n, i) => {
        const a = (n * 2 + (line[i - 1] ?? n) + (line[i + 1] ?? n)) / 4
        path += ' L' + i + ',' + Math.max(0, 79 - 72 * (a / peak) ** 0.62).toFixed(1)
      })
      return path + ' L255,80Z'
    })
  }, [image])
  return (
    <div className="histogram" title="RGB 直方图 · 当前预览">
      <svg viewBox="0 0 255 80" preserveAspectRatio="none" role="img" aria-label="RGB 直方图">
        {[1, 2, 3, 4].map((i) => (
          <line key={i} x1={i * 51} x2={i * 51} y1="0" y2="80" stroke="#ffffff18" />
        ))}
        {d.map((path, i) => (
          <path
            key={i}
            d={path}
            strokeWidth=".8"
            stroke={['#f96561', '#52e095', '#589dff'][i]}
            fill={['#cf3946', '#26b964', '#286ced'][i]}
            style={{ mixBlendMode: 'screen' }}
            fillOpacity=".63"
          />
        ))}
      </svg>
    </div>
  )
}

export const grad: Partial<Record<Key, string>> = {
  temp: 'linear-gradient(90deg,#6099ff,#ceb9b2 50%,#f2cb52)',
  tint: 'linear-gradient(90deg,#63d993,#c2bcb7 50%,#ed78dc)',
  saturation: 'linear-gradient(90deg,#777,#a98891,#f26f67)',
  vibrance: 'linear-gradient(90deg,#6c767d,#81b4a1,#5fd9ce)',
}
export function range(k: Key) {
  if (k === 'exposure') return { min: -5, max: 5, step: 0.01 }
  return { min: groups.slice(3).some((g) => g.keys.includes(k)) ? 0 : -100, max: 100, step: 1 }
}
export function FaceSelect({
  original,
  edit,
  onSelect,
}: {
  original: HTMLCanvasElement
  edit: Edit
  onSelect: (f: Face | null) => void
}) {
  const { face, individuals } = edit
  const [people, setPeople] = useState<{ face: Face; thumb: string }[] | null>(null)
  useEffect(() => {
    setPeople(null)
    if (import.meta.env.MODE === 'desktop') return
    let live = true
    const timer = setTimeout(async () => {
      const { detectFaces } = await import('../../engine/faces')
      if (!live) return
      const source = resize(original, 540)
      const results = detectFaces(read(source))
      for (const f of individuals) if (!results.some((g) => sameFace(f, g))) results.push(f)
      setPeople(
        results.map((f) => {
          const c = document.createElement('canvas')
          c.width = c.height = 84
          const r = f.size * source.width * 0.68
          c.getContext('2d')!.drawImage(
            source,
            f.x * source.width - r,
            f.y * source.height - r,
            r * 2,
            r * 2,
            0,
            0,
            84,
            84,
          )
          return { face: f, thumb: c.toDataURL() }
        }),
      )
    }, 15)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [original])
  return (
    <div className="faces">
      <button className={!face ? 'chosen' : ''} onClick={() => onSelect(null)}>
        <UsersRound size={20} />
        全部肤色
      </button>
      {people?.map(({ face: f, thumb }, i) => (
        <button key={i} onClick={() => onSelect(f)} className={face && sameFace(face, f) ? 'chosen' : ''}>
          <img src={thumb} alt="" />
          人物 {i + 1}
        </button>
      ))}
      {!people ? (
        <small>正在本机检测…</small>
      ) : (
        !people.length && (
          <small>
            <UserRound size={15} /> 未检测到正脸
          </small>
        )
      )}
    </div>
  )
}

export function autoTone(c: HTMLCanvasElement) {
  const pixels = read(resize(c, 200)).data
  const lum = [] as number[]
  for (let i = 0; i < pixels.length; i += 4)
    if (pixels[i + 3]) lum.push(pixels[i] * 0.2126 + pixels[i + 1] * 0.7152 + pixels[i + 2] * 0.0722)
  lum.sort((a, b) => a - b)
  const sample = (k: number) => lum[Math.floor(k * lum.length)] || 1
  const exposure = Math.max(-1.2, Math.min(1.2, Math.log2(122 / sample(0.52)) * 1.25))
  return {
    exposure: Number(exposure.toFixed(2)),
    highlights: -Math.round(Math.max(0, sample(0.96) - 215) * 0.75),
    shadows: Math.round(Math.max(0, 65 - sample(0.07)) * 0.5),
    contrast: Math.round(Math.max(0, 210 - sample(0.94) + sample(0.06)) * 0.2),
  }
}

export type Panel = '调色' | '人像' | '混色' | '质感' | '预设' | '历史' | '曲线' | '局部' | '背景' | '光影'
const shades = ['#fa665f', '#ff993c', '#ffdb4a', '#60cd73', '#36ccd5', '#538bff', '#b680f8', '#e670bd']
export function MixPanel({
  edit,
  onChange,
  processed,
}: {
  edit: Edit
  onChange: (e: Edit, commit: boolean) => void
  processed: HTMLCanvasElement
}) {
  const [index, setIndex] = useState(1)
  const values = edit.mixer ?? colorNames.map(() => ({ hue: 0, sat: 0, lum: 0 }))
  function update(next: Mixer, commit: boolean) {
    const has = next.some((m) => m.hue || m.sat || m.lum)
    onChange({ ...edit, mixer: has ? next : undefined, manualMixer: has }, commit)
  }
  return (
    <>
      <div className="panel-title">
        HSL 混色
        <button title="重置全部颜色" onClick={() => update([], true)}>
          <RotateCcw size={15} />
        </button>
      </div>
      <Histogram image={processed} />
      <div className="color-choices">
        {colorNames.map((n, i) => (
          <button
            key={i}
            aria-label={n + '色'}
            title={n + '色'}
            aria-pressed={i === index}
            style={{ backgroundColor: shades[i] }}
            onClick={() => setIndex(i)}
          />
        ))}
      </div>
      <Fold
        title={colorNames[index] + '色'}
        actions={
          <button
            className="reset"
            title="重置此颜色"
            onClick={() =>
              update(
                values.map((m, i) => (i === index ? { hue: 0, sat: 0, lum: 0 } : m)),
                true,
              )
            }
          >
            <RotateCcw size={13} />
          </button>
        }
      >
        {(
          [
            ['hue', '色相'],
            ['sat', '饱和度'],
            ['lum', '明度'],
          ] as const
        ).map(([key, name]) => {
          const set = (v: number, done: boolean) =>
            update(
              values.map((m, i) => (i === index ? { ...m, [key]: v } : m)),
              done,
            )
          const prev = shades[(index + 7) % 8],
            color = shades[index],
            next = shades[(index + 1) % 8]
          const colors =
            key === 'hue'
              ? [prev, color, next]
              : key === 'sat'
                ? ['#888', color]
                : ['#454547', color, '#efefef']
          return (
            <Slider
              name={name}
              key={key}
              value={values[index][key]}
              min={-100}
              bg={'linear-gradient(90deg,' + colors.join(',') + ')'}
              onDrag={(v) => set(v, false)}
              onCommit={(v) => set(v, true)}
            />
          )
        })}
      </Fold>
    </>
  )
}
type Props = {
  panel: Panel
  original: HTMLCanvasElement
  processed: HTMLCanvasElement
  edit: Edit
  drag: (values: Partial<Adjustments>) => void
  apply: (values: Partial<Adjustments>, title: string, reset?: boolean) => void
  selectFace: (face: Face | null) => void
}
export function Adjust({ panel, original, processed, edit, drag, apply, selectFace }: Props) {
  const shown = panel === '调色' ? groups.slice(0, 3) : panel === '人像' ? [groups[4]] : [groups[3]]
  function clear(ks: Key[], title: string) {
    apply(Object.fromEntries(ks.map((k) => [k, defaults[k]])), '重置' + title, true)
  }
  return (
    <>
      <div className="panel-title">
        {panel === '调色' ? '色彩调节' : panel === '人像' ? '人像美化' : '细节与质感'}
        {panel === '调色' && (
          <button className="auto" onClick={() => apply(autoTone(original), '自动调色')}>
            <WandSparkles size={14} />
            自动
          </button>
        )}
        {panel === '人像' && (
          <button className="auto" onClick={() => apply({ smooth: 60, even: 45, brighten: 20 }, '自然美肤')}>
            <WandSparkles size={14} />
            自然美肤
          </button>
        )}
      </div>
      {panel !== '人像' ? (
        <Histogram image={processed} />
      ) : (
        <FaceSelect original={original} edit={edit} onSelect={selectFace} />
      )}
      {shown.map((g) => (
        <Fold
          title={g.title}
          key={g.title}
          actions={
            <button
              className="reset"
              title={'重置' + g.title}
              aria-label={'重置' + g.title}
              onClick={() => clear(g.keys, g.title)}
            >
              <RotateCcw size={13} />
            </button>
          }
        >
          {g.keys.map((k) => (
            <Slider
              name={labels[k]}
              key={k}
              value={activeValues(edit)[k]}
              bg={grad[k]}
              {...range(k)}
              onDrag={(v) => drag({ [k]: v })}
              onCommit={(v) => apply({ [k]: v }, labels[k])}
            />
          ))}
        </Fold>
      ))}
      {panel === '人像' && (
        <p className="muted-note">
          {edit.face
            ? '此处只调整当前人物的脸部，单人设置不会同步至其他照片。'
            : '选中头像可分别调整脸部。「全部肤色」会影响画面中的相近颜色，单独调整过的人脸保留自己的设置。'}
        </p>
      )}
    </>
  )
}

export function Looks({
  original,
  presets,
  onAdd,
  apply,
  save,
  creative,
  preview,
  count,
}: {
  original: HTMLCanvasElement
  presets: Preset[]
  onAdd: (preset: Preset) => void
  apply: (preset: Preset) => void
  save: () => void
  creative: boolean
  preview: (p: Preset | null) => void
  count: number
}) {
  const [mine, setMine] = useState(false)
  const [amount, setAmount] = useState(100)
  const [index, setIndex] = useState(0)
  const entries = mine ? presets : looks
  useEffect(() => () => preview(null), [preview])
  const tiles = useMemo(() => {
    const raw = read(resize(original, 200))
    return entries.map((p) =>
      pixelsCanvas(
        renderPixels(raw, {
          ...blank(),
          mixer: p.mixer,
          curves: p.curves,
          lut: p.lut,
          develop: p.develop,
          lighting: p.lighting && !p.lighting.useDepth ? p.lighting : undefined,
          values: { ...defaults, ...p.values },
        }),
      ).toDataURL('image/jpeg'),
    )
  }, [entries, original])
  const preset = entries[index]
  return (
    <>
      <div className="panel-title">
        {creative ? '创意配方' : '预设'}
        <button onClick={save} title="保存新预设">
          <Plus size={18} />
        </button>
      </div>
      <div className="look-tab">
        {['精选', '我的'].map((name, i) => (
          <button
            key={i}
            onClick={() => {
              setMine(!!i)
              setIndex(0)
            }}
            className={mine === !!i ? 'active' : ''}
          >
            {name}
          </button>
        ))}
      </div>
      {mine && (
        <PresetFiles
          presets={presets}
          active={preset}
          onAdd={(p) => {
            preview(null)
            setIndex(0)
            setAmount(100)
            onAdd(p)
          }}
        />
      )}
      <div className="look-grid" onMouseLeave={() => preview(null)}>
        {entries.map((p, i) => (
          <button
            key={i}
            className={index === i ? 'chosen' : ''}
            onMouseEnter={() => preview(amount ? scaledPreset(p, amount) : null)}
            onClick={() => setIndex(i)}
            onDoubleClick={() => {
              preview(null)
              if (amount) apply(scaledPreset(p, amount))
            }}
          >
            <img src={tiles[i]} alt="" />
            <span>{p.name}</span>
            {index === i && <Check size={14} />}
          </button>
        ))}
      </div>
      {!preset ? (
        <p className="muted-note">将当前调整保存为预设后，可在这里跨项目使用。</p>
      ) : (
        <div className="look-apply">
          <Slider
            name="强度"
            value={amount}
            reset={100}
            onDrag={(v) => {
              setAmount(v)
              preview(v ? scaledPreset(preset, v) : null)
            }}
            onCommit={(v) => {
              setAmount(v)
              preview(null)
            }}
          />
          <button className="primary" disabled={!amount} onClick={() => apply(scaledPreset(preset, amount))}>
            {creative ? '应用配方到所选 ' + count + ' 张' : '应用「' + preset.name + '」'}
          </button>
          <p>{creative ? '为所选照片批量套用配方，保留各张手动调整。' : '悬停预览，双击应用到当前照片。'}</p>
        </div>
      )}
    </>
  )
}
