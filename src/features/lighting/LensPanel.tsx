import { tr } from '../../i18n/index'
import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import {
  Aperture as ApertureIcon,
  Brush,
  Crosshair,
  Eye,
  EyeOff,
  Focus,
  RefreshCcw,
  RotateCcw,
  ScanFace,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react'
import {
  apertures,
  lensDefaults,
  lensShapes,
  lensConfig,
  lensFrom,
  type Aperture,
  type LensEdit,
} from '../../engine/depth/lens'
import { unpack, type Raster } from '../../engine/masks/raster'
import { hasDepth, hasMatte, lensEdit } from '../editor/scene'
import { preferred } from '../../platform/models'
import type { MaskProps } from '../masks/MaskTools'
import { useModels } from '../models/ModelCenter'
import { Slider } from '../editor/Adjust'
import './lens.css'

type Props = MaskProps & { picking: boolean; onPick: (active: boolean) => void }
type Band = 'center' | 'far' | 'near'
type Drag = { id: number; handle: Band; offset: number; lo: number; hi: number }
const bounded = (v: number) => Math.min(100, Math.max(0, v))

function Shape({ kind }: { kind: Aperture }) {
  return (
    <svg viewBox="0 0 32 32" width="29" height="29" aria-hidden>
      {kind === 'round' ? (
        <circle cx="16" cy="16" r="12" />
      ) : kind === 'bubble' ? (
        <>
          <circle cx="16" cy="16" r="11" fillOpacity=".34" />
          <circle cx="16" cy="16" r="10.6" fill="none" stroke="currentColor" strokeWidth="2.8" />
        </>
      ) : kind === 'cat' ? (
        <path d="M16 2Q-1 16 16 30Q33 16 16 2Z" />
      ) : (
        <polygon
          points={
            kind === 'pentagon' ? '16,2 29,12 24,27 8,27 3,12' : '16,2 26,6 30,16 26,26 16,30 6,26 2,16 6,6'
          }
        />
      )}
    </svg>
  )
}

function histogram(depth: Raster) {
  const bins = new Uint32Array(101)
  for (const value of unpack(depth)) bins[Math.round((value * 100) / 255)]++
  const max = Math.max(1, ...bins)
  return Array.from(bins, (v, i) => i + ',' + (40 - 38 * Math.sqrt(v / max)).toFixed(2)).join(' ')
}

// The histogram is relative disparity, far at left and near at right. The
// selection width maps to the actual distance tolerance used by the renderer.
function FocusBand({
  lens,
  set,
  cancel,
}: {
  lens: LensEdit
  set: (focus: number, range: number, done: boolean) => void
  cancel: () => void
}) {
  const graph = useMemo(() => histogram(lens.depth), [lens.depth])
  const drag = useRef<Drag | null>(null)
  const lo = bounded(lens.plane - lens.range / 2),
    hi = bounded(lens.plane + lens.range / 2)
  function adjust(handle: Band, x: number, done: boolean, low = lo, high = hi) {
    if (handle === 'center') set(Math.round(bounded(x)), lens.range, done)
    else {
      const start = handle === 'far' ? Math.min(high, bounded(x)) : low
      const end = handle === 'near' ? Math.max(start, bounded(x)) : high
      set(Math.round((end + start) / 2), Math.round(end - start), done)
    }
  }
  function at(e: PointerEvent<HTMLDivElement>) {
    const bounds = e.currentTarget.getBoundingClientRect()
    return (100 * (e.clientX - bounds.left)) / bounds.width
  }
  function move(e: PointerEvent<HTMLDivElement>, done: boolean) {
    const capture = drag.current
    if (capture?.id !== e.pointerId) return
    adjust(capture.handle, at(e) - capture.offset, done, capture.lo, capture.hi)
    if (done) drag.current = null
  }
  function keyboard(e: KeyboardEvent, handle: Band, v: number) {
    const d = e.shiftKey ? 5 : 1
    const next = { ArrowLeft: v - d, ArrowDown: v - d, ArrowRight: v + d, ArrowUp: v + d, Home: 0, End: 100 }[
      e.key
    ]
    if (next === undefined) return
    e.preventDefault()
    e.stopPropagation()
    // A grip changes one edge. Integer focus centres use two-unit steps.
    adjust(handle, handle === 'center' ? next : v + 2 * (next - v), true)
  }
  return (
    <div className="lens-band">
      <div
        className="lens-plot"
        role="group"
        aria-label={tr('景深分布')}
        title={tr('拖动选框调整焦点，拖动两侧手柄改变范围。方向键微调。')}
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary) return
          const x = at(e)
          const handle =
            ((e.target as HTMLElement).closest<HTMLElement>('[data-edge]')?.dataset.edge as Band) ?? 'center'
          const inside = x >= lo && x <= hi
          drag.current = {
            id: e.pointerId,
            handle,
            lo,
            hi,
            offset: handle === 'far' ? x - lo : handle === 'near' ? x - hi : inside ? x - lens.plane : 0,
          }
          e.currentTarget.setPointerCapture(e.pointerId)
          if (handle === 'center' && !inside) move(e, false)
        }}
        onPointerMove={(e) => move(e, false)}
        onPointerUp={(e) => move(e, true)}
        onLostPointerCapture={() => {
          if (drag.current) {
            drag.current = null
            cancel()
          }
        }}
      >
        <svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden>
          <polygon points={'0,40 ' + graph + ' 100,40'} />
        </svg>
        <div className="lens-selection" style={{ left: lo + '%', width: hi - lo + '%' }} />
        {(
          [
            ['far', '焦内远端', lo],
            ['near', '焦内近端', hi],
            ['center', '焦点位置', lens.plane],
          ] as const
        ).map(([key, name, x]) => (
          <div
            key={key}
            role="slider"
            tabIndex={0}
            aria-label={tr(name)}
            aria-valuemin={key === 'near' ? lo : 0}
            aria-valuemax={key === 'far' ? hi : 100}
            aria-valuenow={x}
            data-edge={key}
            style={{ left: x + '%' }}
            onKeyDown={(e) => keyboard(e, key, x)}
          />
        ))}
      </div>
      <div className="lens-distance">
        <span>{tr('远')}</span>
        <output>
          {lo} — {hi}
        </output>
        <span>{tr('近')}</span>
      </div>
    </div>
  )
}

export default function LensPanel({
  base,
  edit,
  original,
  open,
  generate,
  onChange,
  gpu,
  overlay,
  onOverlay,
  brush,
  setBrush,
  picking,
  onPick,
}: Props) {
  const { loaded } = useModels()
  const [notice, say] = useState('')
  const lens = edit.lens
  const ready = hasDepth(base)
  const selected = typeof overlay === 'object' ? overlay.layer : undefined
  const painting = brush?.layer === 'focus'
  const source = async () => original

  function stop() {
    if (picking) onPick(false)
    if (painting) setBrush(null)
    if (selected === 'depth' || selected === 'focus') onOverlay(false)
  }
  function update(change: Partial<LensEdit>, title?: string) {
    if (!lens) return
    onChange({ ...base, lens: { ...lens, ...change } }, title)
  }
  function create(refresh = false) {
    const route = preferred('depth')
    if (!ready || (refresh && !route.active)) return open(route.selected.requires, 'depth')
    stop()
    say('')
    void generate(refresh ? '重算镜头景深' : '镜头虚化', async (report) => {
      if (base.lens) return lensEdit(source, base, lensConfig(base.lens), gpu, report, refresh)
      const start = await lensEdit(source, base, { ...lensDefaults, protect: false }, gpu, report)
      if (!hasMatte(base)) return start
      // A landscape still supports optical depth when the segmenter finds
      // no human subject. Explicit protection requests below report failures.
      try {
        return await lensEdit(source, start, lensDefaults, gpu, report)
      } catch (error) {
        if (error instanceof Error && error.message.includes('取消')) throw error
        report('未取得人物选区，改用画面中心')
        say(tr('未取得人物选区，已按画面中央的景深自动对焦。'))
        return start
      }
    })
  }
  function protect(next: boolean) {
    if (!lens) return
    stop()
    say('')
    if (!next) {
      update({ protect: false }, '取消保护人物')
      return
    }
    if (!hasMatte(base)) return open(preferred('cutout').selected.requires, 'cutout')
    if (lens.matte) {
      update({ protect: true }, '保护人物')
      return
    }
    void generate('保护人物', (report) =>
      lensEdit(source, base, { ...lensConfig(lens), protect: true }, gpu, report),
    )
  }
  function automatic() {
    if (!lens) return
    stop()
    say('')
    update(lensFrom({ ...lensConfig(lens), auto: true }, lens.depth, lens.matte, lens), '自动对焦')
  }
  function choose() {
    if (painting) setBrush(null)
    say('')
    onPick(!picking)
  }
  function focus(plane: number, range: number, done: boolean) {
    if (picking) onPick(false)
    update({ auto: false, point: undefined, focus: plane, plane, range }, done ? '调整焦点范围' : undefined)
  }
  function show(layer: 'depth' | 'focus') {
    onOverlay(selected === layer ? false : { layer })
  }
  function paint(mode: 'add' | 'remove') {
    if (picking) onPick(false)
    const active = painting && brush.mode === mode
    setBrush(active ? null : { layer: 'focus', mode })
    onOverlay(active ? false : { layer: 'focus' })
  }
  function slider(field: 'strength' | 'highlights' | 'range' | 'foreground' | 'background', title: string) {
    if (!lens) return null
    return (
      <Slider
        name={title}
        value={lens[field]}
        reset={lensDefaults[field]}
        onDrag={(n) => update({ [field]: n })}
        onCommit={(n) => update({ [field]: n }, title)}
      />
    )
  }
  function shape(kind: Aperture) {
    if (lens) update({ aperture: kind }, '光斑 · ' + lensShapes[kind])
  }
  return (
    <section
      className="lens-panel"
      aria-label={tr('镜头虚化')}
      onKeyDown={(e) => {
        // Let keyboard users traverse the inspector without toggling the editor's
        // Tab / space shortcuts for hiding panels or showing the original photo.
        if (e.key === 'Tab' || e.key === ' ') e.stopPropagation()
      }}
    >
      <div className="panel-title">
        <span>{tr('镜头虚化')}</span>
        <div className="lens-actions">
          <button aria-label={tr('选择景深算法')} title={tr('对比并设置景深模型')} onClick={() => open([], 'depth')}>
            <SlidersHorizontal size={14} />
          </button>
          {lens && (
            <>
              <button
                aria-label={tr('启用镜头虚化')}
                aria-pressed={lens.enabled}
                title={lens.enabled ? tr('暂停虚化') : tr('启用虚化')}
                onClick={() => {
                  stop()
                  update({ enabled: !lens.enabled }, lens.enabled ? '暂停镜头虚化' : '启用镜头虚化')
                }}
              >
                {lens.enabled ? <Eye size={15} /> : <EyeOff size={15} />}
              </button>
              <button aria-label={tr('重算深度')} title={tr('按当前设置重新估计深度')} onClick={() => create(true)}>
                <RefreshCcw size={14} />
              </button>
              <button
                aria-label={tr('重置镜头虚化')}
                title={tr('移除虚化和本张修正笔刷')}
                onClick={() => {
                  stop()
                  say('')
                  onChange({ ...base, lens: undefined }, '重置镜头虚化')
                }}
              >
                <RotateCcw size={15} />
              </button>
            </>
          )}
        </div>
      </div>
      {!lens ? (
        <div className="lens-empty">
          <div className="lens-examples" aria-hidden>
            {apertures.map((kind) => (
              <Shape kind={kind} key={kind} />
            ))}
          </div>
          <button className="lens-generate" disabled={!loaded} onClick={() => create()}>
            <Sparkles size={14} />
            {ready ? tr('生成镜头虚化') : tr('安装场景深度')}
          </button>
          <p>
            {ready
              ? tr('在本机分析前后景。生成后可点选焦点，调整光斑形状并用笔刷修正。')
              : tr('需要场景深度。请在模型中心选择并安装，已下载的模型可离线使用。')}
          </p>
        </div>
      ) : (
        <>
          {!lens.enabled && <p className="lens-muted">{tr('已暂停虚化，点击上方眼睛重新启用。')}</p>}
          <fieldset disabled={!lens.enabled} inert={!lens.enabled}>
            <div className="lens-group">
              {slider('strength', '虚化程度')}
              <h4>
                <ApertureIcon size={14} />
                {tr('光斑形状')}
              </h4>
              <div
                className="lens-forms"
                role="group"
                aria-label={tr('光斑形状')}
                onKeyDown={(e) => {
                  const delta = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
                  if (!delta) return
                  e.preventDefault()
                  e.stopPropagation()
                  const buttons = Array.from(e.currentTarget.querySelectorAll('button'))
                  const next =
                    (buttons.indexOf(e.target as HTMLButtonElement) + delta + buttons.length) % buttons.length
                  buttons[next].focus()
                  shape(apertures[next])
                }}
              >
                {apertures.map((kind) => (
                  <button key={kind} aria-pressed={lens.aperture === kind} onClick={() => shape(kind)}>
                    <Shape kind={kind} />
                    <span>{tr(lensShapes[kind])}</span>
                  </button>
                ))}
              </div>
              {slider('highlights', '光斑亮度')}
            </div>
            <div className="lens-group">
              <div className="lens-focus-heading">
                <h4>{tr('焦点范围')}</h4>
                <label>
                  <input type="checkbox" checked={lens.protect} onChange={(e) => protect(e.target.checked)} />
                  {tr('保护人物')}
                </label>
              </div>
              <div className="lens-modes">
                <button aria-pressed={lens.auto && !picking} onClick={automatic}>
                  <ScanFace size={14} />
                  {tr('自动对焦')}
                </button>
                <button aria-pressed={picking} aria-label={tr('点选对焦')} onClick={choose}>
                  <Crosshair size={14} />
                  {picking ? tr('结束对焦') : tr('点选对焦')}
                </button>
              </div>
              {picking ? (
                <p>{tr('点击照片确定焦平面。点选会关闭人物保护，可再手动开启。')}</p>
              ) : notice ? (
                <p>{tr(notice)}</p>
              ) : null}
              <FocusBand lens={lens} set={focus} cancel={() => onChange(base, '取消调整')} />
              <Slider
                name="焦点距离"
                value={lens.plane}
                reset={lensDefaults.focus}
                onDrag={(n) => focus(n, lens.range, false)}
                onCommit={(n) => focus(n, lens.range, true)}
              />
              {slider('range', '焦内范围')}
              {slider('foreground', '前景虚化')}
              {slider('background', '背景虚化')}
              <div className="lens-display">
                <button
                  aria-label={tr('显示深度图')}
                  aria-pressed={selected === 'depth'}
                  onClick={() => show('depth')}
                >
                  <span className="lens-depth-key" />
                  {tr('景深可视化')}
                </button>
                <button
                  aria-label={tr('显示焦内')}
                  aria-pressed={selected === 'focus'}
                  onClick={() => show('focus')}
                >
                  <span className="lens-focus-key" />
                  {tr('显示焦内')}
                </button>
              </div>
              {selected === 'depth' && <p>{tr('深紫为远景，浅黄为近景。亮带表示对焦范围。')}</p>}
              {selected === 'focus' && <p>{tr('金色表示保留清晰的区域。关闭叠层可查看成片效果。')}</p>}
            </div>
            <div className="lens-group">
              <div className="lens-focus-heading">
                <h4>{tr('涂抹优化')}</h4>
                <button
                  title={tr('清除本张全部焦内和虚化笔刷')}
                  aria-label={tr('清除笔刷')}
                  disabled={!lens.paint}
                  onClick={() => {
                    stop()
                    update({ paint: undefined }, '清除虚化笔刷')
                  }}
                >
                  <Trash2 size={13} />
                  {tr('清除笔刷')}
                </button>
              </div>
              <div className="lens-modes">
                <button
                  aria-label={tr('焦内笔刷')}
                  aria-pressed={painting && brush.mode === 'remove'}
                  onClick={() => paint('remove')}
                >
                  <Focus size={14} />
                  {tr('清晰')}
                </button>
                <button
                  aria-label={tr('虚化笔刷')}
                  aria-pressed={painting && brush.mode === 'add'}
                  onClick={() => paint('add')}
                >
                  <Brush size={14} />
                  {tr('虚化')}
                </button>
              </div>
              <p>
                {painting
                  ? tr('在照片上涂抹。再次点击当前笔刷即可结束。')
                  : tr('清晰笔刷保留原有细节，虚化笔刷可覆盖人物保护。')}
              </p>
            </div>
          </fieldset>
        </>
      )}
    </section>
  )
}
