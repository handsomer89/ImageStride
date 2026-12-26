import { useMemo, useRef, type ReactNode } from 'react'
import { Check, Dices, Brush, Eraser, ImagePlus, RotateCcw, Settings2, Undo2, X } from 'lucide-react'
import {
  regions,
  ratios,
  sides,
  newSeed,
  defaultPlacement,
  type Workflow,
  type Selection,
} from '../../engine/generation/workflow'
import { resize } from '../../engine/render'
import type { BrushMode } from '../../engine/masks/brush'
import type { Reference } from './reference'

type Settings = { value: Workflow; change: (patch: Partial<Workflow>) => void }
type Option<T extends string> = {
  value: T
  choices: Record<T, string>
  change: (value: T) => void
  label: string
}
function Choice<T extends string>({ value, choices, change, label }: Option<T>) {
  return (
    <label className="gw-field">
      {label}
      <select aria-label={label} value={value} onChange={(e) => change(e.target.value as T)}>
        {Object.entries<string>(choices).map(([id, title]) => (
          <option key={id} value={id}>
            {title}
          </option>
        ))}
      </select>
    </label>
  )
}
export function Bar({
  label,
  min = 0,
  max = 100,
  value,
  change,
  step = 1,
  unit = '',
}: {
  label: string
  min?: number
  max?: number
  value: number
  change: (v: number) => void
  step?: number
  unit?: string
}) {
  return (
    <label className="gw-bar">
      {label}
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => change(e.target.valueAsNumber)}
      />
      <output>
        {value}
        {unit}
      </output>
    </label>
  )
}

export function PaintControls({
  value: w,
  change,
  eraser,
  brush,
  size,
  diameter,
  busy,
  undo,
  erase,
  reset,
  dirty,
  done,
}: Settings & {
  eraser: (v: BrushMode) => void
  brush: BrushMode | null
  size: (v: number) => void
  diameter: number
  busy: boolean
  dirty: boolean
  undo: () => void
  erase: () => void
  reset: () => void
  done: () => void
}) {
  if (w.mode === 'insert') {
    const position = w.placement ?? defaultPlacement
    return (
      <>
        <Bar
          min={4}
          max={100}
          label="物件大小"
          unit="%"
          value={Math.round(position.size * 100)}
          change={(v) => change({ placement: { ...position, size: v / 100 } })}
        />
        <p>点选位置或拖动方框，生成后还能调整大小。物件会以透明图层叠在照片上。</p>
      </>
    )
  }
  if (w.mode === 'extend')
    return (
      <>
        <Choice label="延伸方向" value={w.side} choices={sides} change={(side) => change({ side })} />
        <Bar min={5} label="延伸比例" value={w.extend} change={(extend) => change({ extend })} unit="%" />
        <p>仅生成外沿。原画面按实际像素覆盖回中心区域。</p>
      </>
    )
  return (
    <>
      {w.mode === 'edit' && (
        <Choice<Selection>
          label="生效区域"
          value={w.region}
          choices={regions}
          change={(region) => change({ region })}
        />
      )}
      {w.region !== 'all' && (
        <>
          {busy ? (
            <p>正在本机生成选区…</p>
          ) : (
            <>
              <div className="gw-inline">
                <button aria-pressed={brush === 'add'} onClick={() => eraser('add')}>
                  <Brush size={14} />
                  涂抹
                </button>
                <button aria-pressed={brush === 'remove'} onClick={() => eraser('remove')}>
                  <Eraser size={14} />
                  擦除
                </button>
                <button aria-label="撤销选区笔画" title="撤销一笔 Ctrl+Z" disabled={!dirty} onClick={undo}>
                  <Undo2 size={15} />
                </button>
                <button aria-label="还原选区" title="还原初始选区" disabled={!dirty} onClick={reset}>
                  <RotateCcw size={14} />
                </button>
              </div>
              {brush && <Bar min={3} max={256} label="画笔直径" value={diameter} change={size} unit=" px" />}
              <div className="gw-inline">
                <span>{brush ? '红色部分将被替换' : '可按需手动修正'}</span>
                {brush && (
                  <button onClick={done}>
                    <Check size={13} />
                    完成选区
                  </button>
                )}
                {!brush && <button onClick={erase}>查看选区</button>}
              </div>
            </>
          )}
        </>
      )}
    </>
  )
}

export function PromptControls({ value: w, change }: Settings) {
  return (
    <>
      <label className="gw-prompt">
        <textarea
          maxLength={1800}
          aria-label="生成指令"
          value={w.prompt}
          placeholder={w.mode === 'draw' ? '描述想生成的画面' : '描述需要改什么、保留什么'}
          onChange={(e) => change({ prompt: e.target.value })}
        />
        <small>{w.prompt.length} / 1800</small>
      </label>
      {w.variant === 'standard' && (
        <details className="gw-neg">
          <summary>反向提示词</summary>
          <textarea
            maxLength={700}
            aria-label="反向提示词"
            value={w.negative}
            onChange={(e) => change({ negative: e.target.value })}
          />
          {w.cfg === 1 && <p>提高引导系数到 1 以上，反向提示词才会参与采样。</p>}
        </details>
      )}
    </>
  )
}
export function InferenceControls({
  value: w,
  change,
  manage,
  compact,
  toggle,
  description,
}: Settings & {
  manage: () => void
  compact: boolean
  toggle: (c: boolean) => void
  description: string
}) {
  return (
    <>
      <button className="gw-engine" onClick={manage} aria-label="管理生成模型">
        <span>
          <strong>
            千问 2.1 {w.variant === 'standard' ? '标准版' : 'Turbo'} ·{' '}
            {w.variant === 'turbo4' ? 'INT4' : 'INT8'}
          </strong>
          <small>{description}</small>
        </span>
        <Settings2 size={16} />
      </button>
      {w.mode === 'draw' && (
        <Choice
          label="画幅比例"
          value={w.aspect}
          choices={
            Object.fromEntries(Object.keys(ratios).map((k) => [k, k])) as Record<keyof typeof ratios, string>
          }
          change={(aspect) => change({ aspect })}
        />
      )}
      <label className="gw-field">
        生成分辨率
        <select
          aria-label="生成分辨率"
          value={w.resolution}
          onChange={(e) => change({ resolution: Number(e.target.value) as Workflow['resolution'] })}
        >
          <option value="512">512 · 试样</option>
          <option value="768">768 · 轻量</option>
          <option value="1024">1024 · 推荐</option>
          <option value="1280">1280 · 精细</option>
        </select>
      </label>
      <details className="gw-advanced">
        <summary>高级设置</summary>
        <label className="gw-check">
          <input type="checkbox" checked={compact} onChange={(e) => toggle(e.target.checked)} />
          节省显存<span>分段载入</span>
        </label>
        {w.variant === 'standard' ? (
          <>
            <Bar min={4} max={40} label="采样步数" value={w.steps} change={(steps) => change({ steps })} />
            <Bar
              min={1}
              max={6}
              label="引导系数"
              step={0.1}
              value={w.cfg}
              change={(cfg) => change({ cfg })}
            />
          </>
        ) : (
          <p>Turbo 采用 8 步固定时间表，Euler 采样，引导系数 1。</p>
        )}
        <label className="gw-check">
          <input type="checkbox" checked={w.random} onChange={(e) => change({ random: e.target.checked })} />
          每次使用随机种子
        </label>
        <div className="gw-inline">
          <input
            type="number"
            aria-label="生成种子"
            min={0}
            max={4294967295}
            value={w.seed}
            disabled={w.random}
            onChange={(e) =>
              change({ seed: Math.max(0, Math.min(4294967295, Math.floor(Number(e.target.value) || 0))) })
            }
          />
          <button aria-label="随机种子" onClick={() => change({ seed: newSeed(), random: false })}>
            <Dices size={15} />
          </button>
        </div>
      </details>
    </>
  )
}
export function ReferencePicker({
  reference,
  loading,
  load,
  clear,
}: {
  reference?: Reference
  loading: boolean
  load: (file: File) => Promise<void>
  clear: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const preview = useMemo(() => reference && resize(reference.image, 60).toDataURL(), [reference])
  const action = loading ? '取消读取参考图' : '移除参考图'
  return (
    <div className="gw-reference" aria-busy={loading}>
      <button onClick={() => input.current?.click()}>
        {preview ? <img alt="" src={preview} /> : <ImagePlus size={16} />}
        <span>{loading ? '读取参考图…' : (reference?.name ?? '添加参考图（可选）')}</span>
      </button>
      {(loading || reference) && (
        <button aria-label={action} title={action} onClick={clear}>
          <X size={15} />
        </button>
      )}
      <input
        ref={input}
        type="file"
        accept=".jpg,.jpeg,.png,.webp"
        aria-label="参考图文件"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) void load(f)
        }}
      />
    </div>
  )
}
export function Section({
  title,
  children,
  active,
  id,
}: {
  title: string
  children: ReactNode
  active: boolean
  id: string
}) {
  return (
    <section className="gw-section" data-step={id} data-current={active}>
      <h4>{title}</h4>
      {children}
    </section>
  )
}
