import { ModelButton } from '../models/ModelHint'
import { tr } from '../../i18n/index'
import { useMemo, useRef, type ReactNode } from 'react'
import {
  Check,
  Dices,
  Brush,
  Eraser,
  ImagePlus,
  Lasso,
  MousePointerClick,
  Redo2,
  RotateCcw,
  Settings2,
  Undo2,
  X,
} from 'lucide-react'
import {
  regions,
  ratios,
  sides,
  newSeed,
  defaultPlacement,
  regionActions,
  regionTaskOf,
  type RegionTask,
  type Workflow,
  type Selection,
} from '../../engine/generation/workflow'
import { resize } from '../../engine/render'
import type { SelectionTool } from '../../engine/generation/marks'
import { isPointTool, pointLimit } from '../../engine/generation/object'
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
      {tr(label)}
      <select aria-label={tr(label)} value={value} onChange={(e) => change(e.target.value as T)}>
        {Object.entries<string>(choices).map(([id, title]) => (
          <option key={id} value={id}>
            {tr(title)}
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
      {tr(label)}
      <input
        type="range"
        aria-label={tr(label)}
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

const guides: Record<RegionTask, string> = {
  replace: '选中原物件，给新轮廓留出空间。用擦除工具保留手指。',
  remove: '选中杂物和残影，边缘多留一点。相距较远的目标可分次消除。',
  restore: '覆盖破损和裂纹，保留附近完好的纹理、边线作为参照。',
}
const localTips = new Map([
  ['鞋面去污', '点选鞋面后擦掉鞋带、标志和脚踝。只有几处泥点时直接涂抹。'],
  ['裙摆平整', '只选需要理顺的裙摆，可用擦除保留设计褶裥、鞋子和裙边。'],
  ['去摩尔纹', '放大后圈住伪色或干涉条纹，留出正常织纹作参照。生成后检查图案和文字。'],
  ['补草地', '圈住裸土和稀疏处，保留四周完整草叶。可参考同一场地的草地照片。'],
  ['沙滩清理', '选中杂物，涂满它的投影。靠近海岸线时按干沙、湿沙分开处理。'],
])
const repairRegions = { ...regions, background: '保护人物 · 仅修背景' }

export function RegionChooser({ value, choose }: { value: Workflow; choose: (task: RegionTask) => void }) {
  const active = regionTaskOf(value)
  return (
    <>
      <div role="group" aria-label={tr('局部重绘任务')} className="gw-task-switch">
        {(Object.keys(regionActions) as RegionTask[]).map((key) => (
          <button
            key={key}
            aria-pressed={active === key}
            onClick={() => {
              if (active !== key) choose(key)
            }}
          >
            {tr(regionActions[key])}
          </button>
        ))}
      </div>
      <p className="gw-region-help">{tr(localTips.get(value.name) ?? guides[active])}</p>
    </>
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
  empty,
  object,
  undo,
  canRedo,
  redo,
  protect,
  erase,
  reset,
  dirty,
  done,
}: Settings & {
  eraser: (v: SelectionTool) => void
  brush: SelectionTool | null
  size: (v: number) => void
  diameter: number
  busy: boolean
  empty: boolean
  object?: {
    ready: boolean
    busy: boolean
    count: number
    clear: () => void
    stop: () => void
    models: () => void
  }
  dirty: boolean
  undo: () => void
  canRedo: boolean
  redo: () => void
  protect?: () => void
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
        <p>{tr('点选位置或拖动方框，生成后还能调整大小。物件会以透明图层叠在照片上。')}</p>
      </>
    )
  }
  if (w.mode === 'extend')
    return (
      <>
        <Choice label="延伸方向" value={w.side} choices={sides} change={(side) => change({ side })} />
        <Bar min={5} label="延伸比例" value={w.extend} change={(extend) => change({ extend })} unit="%" />
        <p>{tr('仅生成外沿。原画面按实际像素覆盖回中心区域。')}</p>
      </>
    )
  const foreground = w.mode === 'background' && object?.ready
  return (
    <>
      {w.mode === 'edit' && (
        <>
          <Choice<Selection>
            label="生效区域"
            value={w.region}
            choices={w.name === '老照片修复' ? repairRegions : regions}
            change={(region) => change({ region })}
          />
          {w.name === '老照片修复' && w.region === 'all' && (
            <p>{tr('全图生成可能改变五官。需要保留人物时，选「保护人物 · 仅修背景」或用手动画笔涂抹损伤。')}</p>
          )}
          {w.name === '老照片修复' && w.region === 'background' && (
            <p>{tr('只修复背景。生成前请确认红色选区没有覆盖脸部或衣物，可用擦除修正。')}</p>
          )}
        </>
      )}
      {w.region !== 'all' && (
        <>
          {busy ? (
            <p>{tr('正在本机生成选区…')}</p>
          ) : (
            <>
              {object && (!foreground || isPointTool(brush)) && (
                <div className="gw-inline gw-object-tools">
                  {foreground ? (
                    <span>{tr('保护范围')}</span>
                  ) : (
                    <ModelButton
                      requires={['sam-decoder']}
                      disabled={!object.ready}
                      aria-pressed={isPointTool(brush)}
                      aria-keyshortcuts="W"
                      title={
                        object.ready
                          ? tr('在要修的物件内部点击，自动生成选区 W')
                          : tr('在「模型与算法」的「模型下载」中选择「点击选物」，安装 SAM 2.1 两个组件。')
                      }
                      onClick={() => eraser('point-add')}
                    >
                      <MousePointerClick size={14} />
                      {tr('点选物件')}
                    </ModelButton>
                  )}
                  {!object.ready ? (
                    <button
                      className="gw-object-models"
                      title={tr('打开模型中心，查看 SAM 2.1 的两个组件。下载需手动确认。')}
                      onClick={object.models}
                    >
                      {tr('查看 SAM 2.1 模型')}
                    </button>
                  ) : isPointTool(brush) ? (
                    <>
                      <button
                        aria-pressed={brush === 'point-add'}
                        onClick={() => eraser('point-add')}
                        title={foreground ? tr('点击仍需保护的前景') : tr('点击漏选之处补选')}
                      >
                        {tr('加选')}
                      </button>
                      <button
                        aria-pressed={brush === 'point-remove'}
                        disabled={!object.count}
                        onClick={() => eraser('point-remove')}
                        title={
                          foreground
                            ? tr('点击误保护的背景，也可按住 Alt 点击')
                            : tr('点击多选之处排除，也可按住 Alt 点击')
                        }
                      >
                        {tr('减选')}
                      </button>
                      <button
                        onClick={object.clear}
                        disabled={!object.count}
                        title={tr('仅清除点选，保留手动修正')}
                      >
                        {tr('重选')}
                      </button>
                    </>
                  ) : (
                    <span>
                      {object.count ? tr('已点选 {0} 处 · W 补选', object.count) : tr('点击主体自动选区 · W')}
                    </span>
                  )}
                </div>
              )}
              <div className="gw-inline gw-paint-tools">
                <button aria-pressed={brush === 'add'} onClick={() => eraser('add')} title={tr('画笔涂抹 B')}>
                  <Brush size={14} />
                  {tr('涂抹')}
                </button>
                {w.mode === 'fill' && (
                  <button
                    aria-pressed={brush === 'lasso'}
                    onClick={() => eraser('lasso')}
                    title={tr('沿轮廓圈选，松开闭合 L')}
                  >
                    <Lasso size={14} />
                    {tr('套索')}
                  </button>
                )}
                <button
                  aria-pressed={brush === 'remove'}
                  onClick={() => eraser('remove')}
                  title={tr('从选区擦除 E')}
                >
                  <Eraser size={14} />
                  {tr('擦除')}
                </button>
                <button className="gw-paint-undo" aria-label={tr('撤销选区笔画')} title={tr('撤销一笔 Ctrl+Z')} disabled={!dirty} onClick={undo}>
                  <Undo2 size={15} />
                </button>
                <button aria-label={tr('重做选区笔画')} title={tr('重做一笔 Ctrl+Y')} disabled={!canRedo} onClick={redo}>
                  <Redo2 size={15} />
                </button>
                <button aria-label={tr('还原选区')} title={tr('还原初始选区')} disabled={!dirty} onClick={reset}>
                  <RotateCcw size={14} />
                </button>
              </div>
              {object && isPointTool(brush) ? (
                <div className="gw-inline gw-object-status" role="status" aria-busy={object.busy}>
                  <span>
                    {object.busy
                      ? tr('正在本机识别…')
                      : foreground
                        ? tr('点击保留的物件，Alt+单击减选')
                        : object.count
                          ? tr('可继续点选或用画笔修边')
                          : tr('点击物件内部，Alt+单击减选')}
                    　{object.count} / {pointLimit}
                  </span>
                  {object.busy && <button onClick={object.stop}>{tr('取消识别')}</button>}
                </div>
              ) : brush === 'lasso' ? (
                <p>{tr('沿物件轮廓拖动，松开自动闭合。')}</p>
              ) : (
                brush && <Bar min={3} max={256} label="画笔直径" value={diameter} change={size} unit=" px" />
              )}
              <div className="gw-inline">
                <span>
                  {brush ? (w.mode === 'background' ? tr('红色为换景区') : tr('红色为选区')) : tr('可手动修正')}
                </span>
                {foreground && (
                  <button
                    aria-pressed={isPointTool(brush)}
                    aria-keyshortcuts="W"
                    title={tr('点选花束、衣物等前景，将它们从换景区扣除 · W')}
                    onClick={() => eraser('point-add')}
                  >
                    <MousePointerClick size={14} />
                    {tr('点选保护')}
                  </button>
                )}
                {protect && regionTaskOf(w) === 'replace' && (
                  <button
                    disabled={empty || object?.busy}
                    onClick={protect}
                    title={tr('从选区中扣除识别到的皮肤，可撤销或手动补回误选部分')}
                  >
                    {tr('排除皮肤')}
                  </button>
                )}
                {brush && (
                  <button onClick={done} disabled={object?.busy}>
                    <Check size={13} />
                    {tr('完成选区')}
                  </button>
                )}
                {!brush && <button onClick={erase}>{tr('查看选区')}</button>}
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
          aria-label={tr('生成指令')}
          value={w.prompt}
          placeholder={
            w.mode === 'draw'
              ? tr('描述想生成的画面')
              : w.mode === 'background'
                ? tr('描述场景、光线和视角，例如傍晚海滩、远山和柔和的侧光')
                : w.mode === 'fill' && regionTaskOf(w) === 'replace'
                  ? tr('描述希望换成的物件、材质与颜色')
                  : tr('描述需要改什么、保留什么')
          }
          onChange={(e) => change({ prompt: e.target.value })}
        />
        <small>{w.prompt.length} / 1800</small>
      </label>
      {w.variant === 'standard' && (
        <details className="gw-neg">
          <summary>{tr('反向提示词')}</summary>
          <textarea
            maxLength={700}
            aria-label={tr('反向提示词')}
            value={w.negative}
            onChange={(e) => change({ negative: e.target.value })}
          />
          {w.cfg === 1 && <p>{tr('提高引导系数到 1 以上，反向提示词才会参与采样。')}</p>}
        </details>
      )}
    </>
  )
}
export function InferenceControls({
  children,
  adaptive,
  automatic,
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
  children?: ReactNode
  adaptive: boolean
  automatic: () => void
}) {
  return (
    <>
      <button className="gw-engine" onClick={manage} aria-label={tr('管理生成模型')}>
        <span>
          <strong>
            {tr('千问 2.1')} {w.variant === 'standard' ? tr('标准版') : 'Turbo'} ·{' '}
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
        {tr('生成分辨率')}
        <select
          aria-label={tr('生成分辨率')}
          value={adaptive ? 'auto' : w.resolution}
          onChange={(e) =>
            e.target.value === 'auto'
              ? automatic()
              : change({ resolution: Number(e.target.value) as Workflow['resolution'] })
          }
        >
          <option value="auto">{tr('自动')}{adaptive ? ' · ' + w.resolution : ''}</option>
          <option value="512">{tr('512 · 试样')}</option>
          <option value="768">{tr('768 · 轻量')}</option>
          <option value="1024">{tr('1024 · 均衡')}</option>
          <option value="1280">{tr('1280 · 精细')}</option>
          <option value="1536">{tr('1536 · 试验')}</option>
        </select>
      </label>
      <details className="gw-advanced">
        <summary>{tr('高级设置')}</summary>
        <label className="gw-check">
          <input type="checkbox" checked={compact} onChange={(e) => toggle(e.target.checked)} />
          {tr('节省显存')}<span>{tr('分段载入')}</span>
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
          <p>{tr('Turbo 采用 8 步固定时间表，Euler 采样，引导系数 1。')}</p>
        )}
        <label className="gw-check">
          <input type="checkbox" checked={w.random} onChange={(e) => change({ random: e.target.checked })} />
          {tr('每次使用随机种子')}
        </label>
        <div className="gw-inline">
          <input
            type="number"
            aria-label={tr('生成种子')}
            min={0}
            max={4294967295}
            value={w.seed}
            disabled={w.random}
            onChange={(e) =>
              change({ seed: Math.max(0, Math.min(4294967295, Math.floor(Number(e.target.value) || 0))) })
            }
          />
          <button aria-label={tr('随机种子')} onClick={() => change({ seed: newSeed(), random: false })}>
            <Dices size={15} />
          </button>
        </div>
        {children}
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
        <span>{loading ? tr('读取参考图…') : (reference?.name ?? tr('添加参考图（可选）'))}</span>
      </button>
      {(loading || reference) && (
        <button aria-label={tr(action)} title={tr(action)} onClick={clear}>
          <X size={15} />
        </button>
      )}
      <input
        ref={input}
        type="file"
        accept=".jpg,.jpeg,.png,.webp"
        aria-label={tr('参考图文件')}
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
      <h4>{tr(title)}</h4>
      {children}
    </section>
  )
}
