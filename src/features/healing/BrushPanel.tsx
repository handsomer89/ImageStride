import { tr } from '../../i18n/index'
import { useLayoutEffect, useRef } from 'react'
import { Bandage, Crosshair, Eraser, RefreshCcw, RotateCcw, Stamp, Trash2 } from 'lucide-react'
import { Slider } from '../editor/Adjust'
import { bounds } from '../../engine/healing/lasso'
import { brushRadius, type HealingMode, type HealingPoint } from '../../engine/healing/index'
import type { Session } from './session'

export type Settings = { diameter: number; feather: number; opacity: number }
export const tools = {
  clone: { name: '仿制图章', icon: Stamp, help: '保留样本的颜色和纹理。适合复制规则线条、花纹和边缘。' },
  patch: { name: '修补', icon: Bandage, help: '取样本纹理，按涂抹区周围的明暗和颜色融合。适合皮肤和布料。' },
  remove: {
    name: '智能消除',
    icon: Eraser,
    help: '在周围寻找相似纹理，自动融合边缘。适合小物件、电线和尘点。',
  },
}
export function defaults(image: ImageData, mode: HealingMode): Settings {
  return {
    diameter: Math.max(2, Math.min(88, Math.round(Math.min(image.width, image.height) * 0.05))),
    feather: { clone: 28, patch: 35, remove: 18 }[mode],
    opacity: 100,
  }
}
export function maxDiameter(image: ImageData) {
  return Math.max(2, Math.min(768, Math.floor(Math.min(image.width, image.height) * 0.7)))
}

function Sample({
  image,
  point,
  span,
  label,
  version,
}: {
  image: ImageData
  point: HealingPoint
  span: number
  label: string
  version: number
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const canvas = ref.current!
    const cx = point.x * image.width,
      cy = point.y * image.height
    const sample = document.createElement('canvas')
    sample.width = sample.height = span
    sample.getContext('2d')!.putImageData(image, -Math.round(cx - span / 2), -Math.round(cy - span / 2))
    const ctx = canvas.getContext('2d')!
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(sample, 0, 0, canvas.width, canvas.height)
  }, [image, point.x, point.y, span, version])
  return (
    <figure>
      <canvas ref={ref} width={216} height={216} />
      <figcaption>{tr(label)}</figcaption>
    </figure>
  )
}

type Props = {
  lasso: boolean
  shape: (enabled: boolean) => void
  value: Settings
  mode: HealingMode
  session: Session
  aligned: boolean
  visible: boolean
  onTool: (mode: HealingMode) => void
  setValue: (v: Settings) => void
  align: (v: boolean) => void
  toggle: (v: boolean) => void
  paint: () => void
}

export default function BrushPanel({
  lasso,
  shape,
  mode,
  session,
  value,
  setValue,
  onTool,
  aligned,
  visible,
  align,
  toggle,
  paint,
}: Props) {
  const {
    frame: { raw, before, result },
    last,
    picking,
    sample,
    pick,
  } = session
  const standard = defaults(raw, mode)
  const region = last?.lasso ? bounds(last.points) : undefined
  const span = last
    ? Math.min(
        1280,
        Math.max(
          28,
          Math.round(
            region
              ? 1.5 *
                  Math.max(
                    (region.right - region.left) * raw.width,
                    (region.bottom - region.top) * raw.height,
                  )
              : brushRadius(raw, last.radius) * 4,
          ),
        ),
      )
    : 0
  const target = region?.center ?? last?.points[0]
  const samplePoint =
    target && last?.source
      ? { x: last.source.x + target.x - last.points[0].x, y: last.source.y + target.y - last.points[0].y }
      : target
  const same = last?.mode === mode
  function slider(key: keyof Settings, name: string, min = 0, max = 100) {
    const change = (n: number) => setValue({ ...value, [key]: n })
    return (
      <Slider
        name={name}
        value={value[key]}
        min={min}
        max={max}
        reset={standard[key]}
        onDrag={change}
        onCommit={change}
      />
    )
  }
  return (
    <aside className="hs-controls" aria-label={tr('手动精修设置')}>
      <div className="hs-tabs" role="group" aria-label={tr('修复方式')}>
        {(Object.keys(tools) as HealingMode[]).map((key) => {
          const { name, icon: Icon } = tools[key]
          return (
            <button key={key} aria-pressed={mode === key} onClick={() => onTool(key)}>
              <Icon size={19} />
              {tr(name)}
            </button>
          )
        })}
      </div>
      <p className="hs-description">{tr(tools[mode].help)}</p>
      <div className="hs-part">
        <div className="hs-heading">
          {mode === 'clone' ? (
            <strong>{tr('画笔')}</strong>
          ) : (
            <div className="hs-shape" role="group" aria-label={tr('选择方式')}>
              <button aria-pressed={!lasso} onClick={() => shape(false)}>
                {tr('画笔')}
              </button>
              <button aria-pressed={lasso} title={tr('沿轮廓画出选区（L）')} onClick={() => shape(true)}>
                {tr('圈选')}
              </button>
            </div>
          )}
          <span>{lasso ? tr('向内羽化') : tr('预览像素')}</span>
          <button title={tr('恢复画笔默认值')} aria-label={tr('重置修复画笔')} onClick={() => setValue(standard)}>
            <RotateCcw size={14} />
          </button>
        </div>
        {!lasso && slider('diameter', '画笔大小', 2, maxDiameter(raw))}
        {slider('feather', '羽化')}
        {slider('opacity', '不透明度', 1)}
        <div className="hs-checks">
          {!lasso && mode !== 'remove' && (
            <label title={tr('连续涂抹时，取样点随笔画平移。取消后每一笔都从同一点开始。')}>
              <input type="checkbox" checked={aligned} onChange={(e) => align(e.target.checked)} />
              {tr('对齐取样')}
            </label>
          )}
          <label>
            <input type="checkbox" checked={visible} onChange={(e) => toggle(e.target.checked)} />
            {tr('显示标记')}
          </label>
        </div>
      </div>
      <div className="hs-part">
        <div className="hs-heading">
          <strong>{tr('取样')}</strong>
          <span>
            {picking
              ? tr('等待点选')
              : sample
                ? tr('手动取样')
                : lasso || mode === 'remove'
                  ? tr('自动取样')
                  : tr('Alt + 单击')}
          </span>
        </div>
        <div className="hs-actions">
          <button
            aria-pressed={picking === 'next'}
            onClick={() => {
              paint()
              pick(picking === 'next' ? undefined : 'next')
            }}
          >
            <Crosshair size={14} />
            {picking === 'next' ? tr('取消取样') : tr('选取样本')}
          </button>
          {sample && (
            <button onClick={session.reset}>{lasso || mode === 'remove' ? tr('自动取样') : tr('清除样本')}</button>
          )}
        </div>
        <p>
          {lasso
            ? tr('沿目标画圈后松开，自动寻找样本。也可以从圈内拖到合适的位置重新取样。')
            : mode === 'remove'
              ? tr('直接涂满待移除区域，留一点余量。也可按 Alt 取样，单独指定下一笔的来源。')
              : tr('按住 Alt 单击干净区域取样，再涂抹要修复的位置。青色十字是取样点。')}
        </p>
      </div>
      {same && target && samplePoint && (
        <div className="hs-part hs-last">
          <div className="hs-heading">
            <strong>{tr('上一笔')}</strong>
            <span>{last.source ? tr('拖动青色十字微调') : tr('边界补色')}</span>
            <button onClick={session.discardLast} aria-label={tr('移除上一笔')} title={tr('只移除上一笔，可撤销')}>
              <Trash2 size={14} />
            </button>
          </div>
          <div className="hs-samples">
            <Sample
              image={before}
              point={samplePoint}
              span={span}
              label={last.source ? '样本' : '修复前'}
              version={session.frame.version}
            />
            <Sample
              image={result}
              point={target}
              span={span}
              label="修复后"
              version={session.frame.version}
            />
          </div>
          <div className="hs-actions">
            <button
              aria-pressed={picking === 'last'}
              onClick={() => {
                paint()
                toggle(true)
                pick(picking === 'last' ? undefined : 'last')
              }}
            >
              <Crosshair size={14} />
              {picking === 'last' ? tr('取消重选') : tr('重选上笔样本')}
            </button>
            <button onClick={session.resample}>
              <RefreshCcw size={14} />
              {tr('换一处')}
            </button>
          </div>
        </div>
      )}
    </aside>
  )
}
