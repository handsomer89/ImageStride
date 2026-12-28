import { usePendingEdit } from '../../app/pendingEdit'
import { tr } from '../../i18n/index'
import { useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Bold,
  Copy,
  Eye,
  EyeOff,
  ImagePlus,
  RotateCcw,
  Trash2,
  Type,
  Image as ImageIcon,
} from 'lucide-react'
import { Slider } from '../editor/Adjust'
import { desktop } from '../../platform/desktop'
import { importPhotoLayer } from '../../engine/layerMasters'
import {
  createLayer,
  duplicateLayer,
  fonts,
  importLayerImage,
  reuseLayerImage,
  validLayerImage,
  type Layer,
} from '../../engine/layers'
import './layers.css'

type LayerPanelProps = {
  layers: Layer[]
  onChange: (layers: Layer[], title: string) => void
  onPreview?: (layers: Layer[]) => void
  activeId?: string
  onSelect?: (id: string) => void
}

const blends = {
  'source-over': '正常',
  multiply: '正片叠底',
  screen: '滤色',
  overlay: '叠加',
  'soft-light': '柔光',
  'hard-light': '强光',
  darken: '变暗',
  lighten: '变亮',
  difference: '差值',
  luminosity: '明度',
}

// Generated text-layer names and copy suffixes are UI labels. A title
// derived from the user's first line or an image filename stays verbatim.
function layerTitle(layer: Layer) {
  if (layer.kind !== 'text') return layer.name
  const firstLine = layer.text.trim().split('\n')[0]
  const placeholder = !firstLine || (layer.text === 'ImageStride' && layer.name.startsWith('文字'))
  const base = placeholder ? '文字' : firstLine
  if (!layer.name.startsWith(base)) return layer.name
  const copies = layer.name.slice(base.length)
  if (!/^(?: 副本)*$/.test(copies)) return layer.name
  return (placeholder ? tr(base) : base) + copies.replaceAll('副本', tr('副本'))
}

function Properties({
  layer,
  commit,
  preview,
}: {
  layer: Layer
  commit: (next: Layer, title: string) => void
  preview: (next: Layer) => void
}) {
  const [draft, setDraft] = useState<Layer>()
  const selected = draft ?? layer
  const isText = selected.kind === 'text'
  function change(patch: Partial<Layer>, title: string) {
    const next = { ...selected, ...patch }
    setDraft(undefined)
    commit(next, title)
  }
  function drag(patch: Partial<Layer>) {
    const next = { ...selected, ...patch }
    setDraft(next)
    preview(next)
  }
  function slider(
    key: 'opacity' | 'x' | 'y' | 'size' | 'rotation',
    label: string,
    reset: number,
    min = 0,
    max = 100,
    step = 1,
  ) {
    const scale = key === 'rotation' ? 1 : 100
    const number = (n: number) => ({ [key]: n / scale })
    return (
      <Slider
        name={label}
        value={selected[key] * scale}
        min={min}
        max={max}
        step={step}
        reset={reset}
        onDrag={(v) => drag(number(v))}
        onCommit={(v) => change(number(v), '调整' + label)}
      />
    )
  }
  return (
    <div className="cr-properties">
      {isText && (
        <>
          <textarea
            rows={2}
            maxLength={360}
            value={selected.text}
            aria-label={tr('图层文字')}
            placeholder={tr('输入文字，可换行')}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) e.currentTarget.blur()
            }}
            onChange={(e) =>
              drag({ text: e.target.value, name: e.target.value.trim().split('\n')[0] || '文字' })
            }
            onBlur={() => {
              if (draft) change({}, '编辑文字')
            }}
          />
          <div className="cr-row cr-text">
            <select
              value={selected.font}
              aria-label={tr('字体')}
              onChange={(e) => change({ font: e.target.value }, '更改字体')}
            >
              {Object.entries(fonts).map(([k, name]) => (
                <option key={k} value={k}>
                  {tr(name)}
                </option>
              ))}
            </select>
            <input
              type="color"
              title={tr('文字颜色')}
              aria-label={tr('文字颜色')}
              value={selected.color}
              onChange={(e) => change({ color: e.target.value }, '更改文字颜色')}
            />
            <button
              type="button"
              title={tr('加粗')}
              aria-pressed={selected.bold}
              onClick={() => change({ bold: !selected.bold }, '更改字重')}
            >
              <Bold size={15} />
            </button>
          </div>
        </>
      )}
      <div className="cr-row">
        <select
          aria-label={tr('混合模式')}
          value={selected.blend}
          onChange={(e) => change({ blend: e.target.value as GlobalCompositeOperation }, '设置混合模式')}
        >
          {Object.entries(blends).map(([k, name]) => (
            <option key={k} value={k}>
              {tr(name)}
            </option>
          ))}
        </select>
        <label>
          <input
            type="checkbox"
            checked={!!selected.shadow}
            onChange={(e) => change({ shadow: e.target.checked }, '调整图层投影')}
          />
          {tr('投影')}
        </label>
      </div>
      {slider('opacity', '不透明度', 100)}
      {slider(
        'size',
        isText ? '字号 (%)' : '图宽 (%)',
        isText ? 6.4 : layer.photoFrame ? 100 : 30,
        0.5,
        isText ? 45 : 100,
        0.1,
      )}
      <div className="cr-row cr-position">
        <b>{layer.photoFrame ? tr('贴合原图 · 跟随裁剪和旋转') : tr('位置与旋转')}</b>
        <button
          type="button"
          title={layer.photoFrame ? tr('恢复原图贴合') : tr('重置位置与旋转')}
          onClick={() =>
            change({ x: 0.5, y: 0.5, rotation: 0, ...(layer.photoFrame ? { size: 1 } : {}) }, '重置图层位置')
          }
        >
          <RotateCcw size={14} />
        </button>
      </div>
      {slider('x', '水平 (%)', 50, 0, 100, 0.1)}
      {slider('y', '垂直 (%)', 50, 0, 100, 0.1)}
      {slider('rotation', '旋转 (°)', 0, -180, 180)}
    </div>
  )
}

export default function LayerPanel(props: LayerPanelProps) {
  const { layers, onChange, onPreview, onSelect, activeId } = props
  const [chosen, choose] = useState('')
  const [warning, setWarning] = useState('')
  const [busy, setBusy] = useState(false)
  usePendingEdit(busy)
  const file = useRef<HTMLInputElement>(null)
  const latest = useRef(props)
  latest.current = props
  const active = layers.find((p) => p.id === (activeId ?? chosen)) ?? layers.at(-1)
  const index = active ? layers.indexOf(active) : -1
  function select(id: string) {
    choose(id)
    onSelect?.(id)
  }
  function insert(layer: Layer) {
    const p = latest.current
    p.onChange([...p.layers, layer], layer.kind === 'text' ? '添加文字图层' : '添加图片图层')
    select(layer.id)
    setWarning('')
  }
  async function addImage(input: HTMLInputElement) {
    const selected = input.files?.[0]
    input.value = ''
    if (!selected) return
    setBusy(true)
    try {
      const imported = desktop
        ? await importPhotoLayer(selected, desktop.storeLayerMaster)
        : await importLayerImage(selected)
      if (input.isConnected) insert(imported)
    } catch (error) {
      setWarning(
        error instanceof Error && error.message.includes('图层')
          ? error.message
          : '无法读取图片，请使用 PNG、JPEG 或 WebP。',
      )
    } finally {
      setBusy(false)
    }
  }
  function shift(direction: number) {
    const next = [...layers]
    next.splice(index + direction, 0, ...next.splice(index, 1))
    onChange(next, direction > 0 ? '上移图层' : '下移图层')
  }
  function replace(next: Layer) {
    return layers.map((item) => (item.id === next.id ? reuseLayerImage(item, next) : item))
  }
  return (
    <section className="cr-layers">
      <div className="panel-title">
        {tr('图层')}<span>{tr('{0} 个 · 当前照片', layers.length)}</span>
      </div>
      <div className="cr-add">
        <button type="button" onClick={() => insert(createLayer('text'))}>
          <Type size={16} />
          {tr('添加文字')}
        </button>
        <button type="button" onClick={() => file.current?.click()} disabled={busy}>
          <ImagePlus size={16} />
          {busy ? tr('读取中…') : tr('图片水印')}
        </button>
        <input
          hidden
          ref={file}
          type="file"
          aria-label={tr('选择图片水印')}
          accept="image/png,image/jpeg,image/webp"
          onChange={(e) => addImage(e.currentTarget)}
        />
      </div>
      {warning && <p role="alert">{tr(warning)}</p>}
      {active && (
        <>
          <div className="cr-stack">
            {[...layers].reverse().map((layer) => (
              <div key={layer.id} className="cr-item" data-active={layer.id === active.id}>
                <button
                  type="button"
                  title={layer.visible ? tr('隐藏图层') : tr('显示图层')}
                  onClick={() =>
                    onChange(
                      replace({ ...layer, visible: !layer.visible }),
                      layer.visible ? '隐藏图层' : '显示图层',
                    )
                  }
                >
                  {layer.visible ? <Eye size={15} /> : <EyeOff size={15} />}
                </button>
                <button
                  type="button"
                  title={layerTitle(layer)}
                  onClick={() => select(layer.id)}
                  aria-pressed={layer.id === active.id}
                >
                  {layer.kind === 'text' ? (
                    <Type size={16} />
                  ) : validLayerImage(layer.src) ? (
                    <img src={layer.src} alt="" />
                  ) : (
                    <ImageIcon size={16} />
                  )}
                  <span>{layerTitle(layer)}</span>
                  <small>{Math.round(layer.opacity * 100)}%</small>
                </button>
              </div>
            ))}
          </div>
          <div className="cr-row cr-order">
            <button
              type="button"
              title={tr('上移图层')}
              disabled={index === layers.length - 1}
              onClick={() => shift(1)}
            >
              <ArrowUp size={16} />
            </button>
            <button type="button" title={tr('下移图层')} disabled={!index} onClick={() => shift(-1)}>
              <ArrowDown size={16} />
            </button>
            <button
              type="button"
              title={tr('复制图层')}
              onClick={() => {
                const clone = duplicateLayer(active)
                const next = [...layers]
                next.splice(index + 1, 0, clone)
                onChange(next, '复制图层')
                select(clone.id)
              }}
            >
              <Copy size={15} />
            </button>
            <button
              type="button"
              title={tr('删除图层')}
              onClick={() => {
                const next = layers.filter((layer) => layer !== active)
                onChange(next, '删除图层')
                select(next[Math.max(0, index - 1)]?.id ?? '')
              }}
            >
              <Trash2 size={15} />
            </button>
          </div>
          {active.master && (
            <p className="cr-master" title={tr('仅在编辑时缩小预览，导出会使用完整图层')}>
              {tr('高清图层 ·')} {active.master.width} × {active.master.height}
            </p>
          )}
          <Properties
            key={active.id}
            layer={active}
            preview={(next) => onPreview?.(replace(next))}
            commit={(next, title) => onChange(replace(next), title)}
          />
        </>
      )}
    </section>
  )
}
