import { tr } from '../../i18n/index'
import { useEffect, useRef, useState } from 'react'
import {
  RotateCcw,
  SlidersHorizontal,
  Scissors,
  Star,
  Pipette,
  ImagePlus,
  Trash2,
  Sparkles,
} from 'lucide-react'
import { Fold, Slider } from '../editor/Adjust'
import { ModelNeeded, useModels } from '../models/ModelCenter'
import { activeCutout, preferred } from '../../platform/models'
import { desktop } from '../../platform/desktop'
import { matteFor } from '../../engine/masks/prepare'
import { cutoutLabels } from '../../engine/masks/cutout'
import { withoutImage, type MatteQuality, type PhotoBackdrop } from '../../engine/masks/background'
import { backgroundDefaults, type BackgroundSettings } from '../../engine/masks/backdrop'
import { centeredImage, imageDefaults, imageReader } from '../../engine/masks/backgroundImage'
import { backgroundDimensions } from '../../engine/masks/backgroundMaster'
import type { Raster } from '../../engine/masks/raster'
import { importBackground } from './backgroundImport'
import { MaskTools, type MaskProps } from './MaskTools'

const modes = [
  ['solid', '纯色'],
  ['gradient', '渐变'],
  ['image', '我的'],
  ['blur', '虚化'],
  ['transparent', '透明'],
] as const
const colors = [
  '#ffffff',
  '#e6e8eb',
  '#babfc6',
  '#438edb',
  '#275dbe',
  '#e13639',
  '#a32230',
  '#232328',
  '#cee7f6',
  '#90bce8',
  '#c3dbcc',
  '#ebd6c2',
]
function favorites() {
  try {
    const list = JSON.parse(localStorage.getItem('backdrop-colors') ?? '[]')
    if (Array.isArray(list))
      return list.filter((c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c)).slice(0, 6) as string[]
  } catch {}
  return []
}

function ColorValue({
  name,
  value,
  change,
}: {
  name: string
  value: string
  change: (color: string, done: boolean) => void
}) {
  const [input, type] = useState<string>()
  return (
    <div className="bg-value">
      <label>{tr(name)}</label>
      <input
        type="color"
        aria-label={tr('{0}取色', tr(name))}
        value={value}
        onChange={(e) => change(e.target.value, true)}
      />
      <input
        type="text"
        aria-label={tr(name) + ' HEX'}
        value={input ?? value.toUpperCase()}
        maxLength={7}
        onChange={(e) => type(e.target.value)}
        onBlur={() => {
          if (input && /^#?[\da-f]{6}$/i.test(input)) change('#' + input.replace('#', '').toLowerCase(), true)
          type(undefined)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
        }}
      />
    </div>
  )
}
function ImagePreview({ image }: { image: Raster }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current!
    const ratio = Math.min(152 / image.w, 104 / image.h)
    const w = (canvas.width = Math.max(1, Math.round(image.w * ratio)))
    const h = (canvas.height = Math.max(1, Math.round(image.h * ratio)))
    const ctx = canvas.getContext('2d')!
    const frame = ctx.createImageData(w, h)
    const read = imageReader(image, { imageFit: 'stretch' }, w, h, [25, 26, 30])
    const pixel = new Float64Array(3)
    for (let y = 0, i = 0; y < h; y++)
      for (let x = 0; x < w; x++, i += 4) {
        read(x, y, pixel)
        frame.data.set(pixel, i)
        frame.data[i + 3] = 255
      }
    ctx.putImageData(frame, 0, 0)
  }, [image])
  return <canvas ref={ref} aria-label={tr('背景照片缩略图')} />
}
export default function BackgroundPanel(props: MaskProps & { onGenerate: () => void }) {
  const { edit, base, onChange, original, gpu, generate, open, onOverlay, setBrush } = props
  const settings = edit.background
  const imageSize = settings?.image && backgroundDimensions(settings.image)
  useModels()
  const [favorite, setFavorite] = useState(favorites)
  const [notice, say] = useState('')
  const [browse, setBrowse] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  const mode = browse && !settings?.image ? 'image' : settings?.mode
  function choose(next: BackgroundSettings['mode'], title: string) {
    if (!settings) return
    setBrowse(next === 'image' && !settings.image)
    if ((next === 'image' && !settings.image) || settings.mode === next) return
    update({ mode: next }, next === 'image' ? '使用背景照片' : title + '背景')
  }
  async function load(file: File) {
    if (!settings || active.current) return
    const controller = new AbortController()
    active.current = controller
    try {
      await generate(settings.image ? '替换背景照片' : '添加背景照片', async (report) => {
        const image = await importBackground(file, report, controller.signal)
        if (controller.signal.aborted) throw Error('已取消背景导入')
        report('正在应用背景照片')
        setBrowse(false)
        setBrush(null)
        onOverlay(false)
        return { ...base, background: { ...imageDefaults, ...settings, mode: 'image', image } }
      })
    } finally {
      active.current = null
    }
  }
  const cutout = preferred('cutout')
  const choice = activeCutout(!!base.semantic)
  function extract(quality: MatteQuality) {
    setBrush(null)
    onOverlay(false)
    void generate(quality === 'semantic' ? '快速抠图' : cutoutLabels[quality], async () => {
      const matte = await matteFor(original, gpu, quality, base.semantic?.map)
      return { ...base, background: { ...(settings ?? backgroundDefaults), matte, quality } }
    })
  }
  function update(patch: Partial<PhotoBackdrop>, title?: string) {
    if (settings) onChange({ ...base, background: { ...settings, ...patch } }, title)
  }
  function slider(k: 'blur' | 'clean' | 'edge' | 'softness' | 'angle', name: string, min = 0, max = 100) {
    return (
      <Slider
        name={name}
        min={min}
        max={max}
        value={settings![k]}
        reset={backgroundDefaults[k]}
        onDrag={(v) => update({ [k]: v })}
        onCommit={(v) => update({ [k]: v }, name)}
      />
    )
  }
  function position(k: keyof typeof centeredImage, name: string, min = -100, max = 100) {
    return (
      <Slider
        name={name}
        min={min}
        max={max}
        value={settings![k] ?? centeredImage[k]}
        reset={centeredImage[k]}
        onDrag={(v) => update({ [k]: v })}
        onCommit={(v) => update({ [k]: v }, name)}
      />
    )
  }
  function swatches(list: string[]) {
    return (
      <div className="bg-swatches">
        {list.map((c) => (
          <button
            key={c}
            style={{ backgroundColor: c }}
            title={c.toUpperCase()}
            aria-label={tr('底色 {0}', c)}
            aria-pressed={settings?.color === c}
            onClick={() => update({ color: c }, '更换底色')}
          />
        ))}
      </div>
    )
  }
  const colorful = mode === 'solid' || mode === 'gradient'
  const stored = settings && favorite.includes(settings.color)
  return (
    <div className="background-panel">
      <div className="panel-title">
        {tr('背景调整')}
        <button
          type="button"
          className="is-intensive bg-generate"
          aria-haspopup="dialog"
          onClick={props.onGenerate}
        >
          <Sparkles size={14} />
          {tr('AI 背景')}
        </button>
        <button
          aria-label={tr('移除背景调整')}
          disabled={!settings}
          title={tr('移除背景调整')}
          onClick={() => {
            setBrowse(false)
            onOverlay(false)
            setBrush(null)
            onChange({ ...base, background: undefined }, '移除背景调整')
          }}
        >
          <RotateCcw size={14} />
        </button>
      </div>
      <Fold
        title="人物抠图"
        actions={
          <button
            aria-label={tr('选择抠图算法')}
            title={tr('在模型与算法中对比抠图效果')}
            onClick={() => open([], 'cutout')}
          >
            <SlidersHorizontal size={14} />
          </button>
        }
      >
        {choice ? (
          <button className="mask-scan" onClick={() => extract(choice)} title={tr(cutoutLabels[choice])}>
            <Scissors size={14} />
            {settings ? tr('重新抠图') : tr('一键抠图')}
          </button>
        ) : (
          <ModelNeeded ids={cutout.selected.requires} title="安装人物抠图" open={open} />
        )}
        <small className="mask-caption">
          {choice && tr(cutoutLabels[choice]) + ' · '}
          {settings ? tr('重新抠图会清除笔刷修正，保留换底设置。') : tr('自动分离人物与背景，可继续修正发丝和边缘。')}
        </small>
      </Fold>
      {settings && (
        <>
          <div className="bg-modes">
            {modes.map(([value, title]) => (
              <button key={value} aria-pressed={mode === value} onClick={() => choose(value, title)}>
                {tr(title)}
              </button>
            ))}
          </div>
          {mode === 'image' && (
            <Fold title="自定义背景照片">
              <input
                ref={picker}
                hidden
                type="file"
                accept="image/jpeg,image/png,image/webp"
                aria-label={tr('导入背景照片')}
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0]
                  e.currentTarget.value = ''
                  if (file) void load(file)
                }}
              />
              {!settings.image ? (
                <button className="bg-choose" onClick={() => picker.current?.click()}>
                  <ImagePlus size={22} />
                  <span>{tr('选择背景照片')}</span>
                  <small title={tr('最长边 16384 像素，最多 6400 万像素')}>{tr('PNG、JPEG、WebP · 256 MiB 以内')}</small>
                  {!desktop && <small>{tr('网页预览最多保存长边 1600 像素')}</small>}
                </button>
              ) : (
                <>
                  <div className="bg-photo">
                    <ImagePreview image={settings.image} />
                    <div>
                      <button onClick={() => picker.current?.click()}>{tr('替换背景照片')}</button>
                      <small>
                        {imageSize?.w} × {imageSize?.h} px
                      </small>
                    </div>
                    <button
                      title={tr('移除背景照片')}
                      aria-label={tr('移除背景照片')}
                      onClick={() => {
                        setBrowse(false)
                        onChange({ ...base, background: withoutImage(settings) }, '移除背景照片')
                      }}
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                  <div className="bg-fit" role="group" aria-label={tr('填充模式')}>
                    <button
                      aria-pressed={settings.imageFit !== 'stretch'}
                      onClick={() => update({ imageFit: 'center' }, '居中对齐')}
                    >
                      {tr('居中对齐')}
                    </button>
                    <button
                      aria-pressed={settings.imageFit === 'stretch'}
                      onClick={() => update({ imageFit: 'stretch' }, '拉伸填充')}
                    >
                      {tr('拉伸填充')}
                    </button>
                  </div>
                  {settings.imageFit !== 'stretch' && (
                    <>
                      <div className="bg-position">
                        {tr('位置与大小')}
                        <button
                          className="reset"
                          aria-label={tr('重置背景位置和大小')}
                          title={tr('重置背景位置和大小')}
                          onClick={() => update(centeredImage, '重置背景位置和大小')}
                        >
                          <RotateCcw size={13} />
                        </button>
                      </div>
                      {position('imageY', '垂直位置')}
                      {position('imageX', '水平位置')}
                      {position('imageScale', '大小', 10, 300)}
                    </>
                  )}
                  <ColorValue
                    name="衬底色"
                    value={settings.color}
                    change={(color) => update({ color }, '更换衬底色')}
                  />
                  <small className="mask-caption">
                    {settings.image.master
                      ? tr('导出时使用原尺寸背景照片。')
                      : desktop && Math.max(settings.image.w, settings.image.h) === 1600
                        ? tr('如原图更大，重新导入可保留原尺寸。')
                        : ''}
                    {tr('透明或未覆盖的区域显示衬底色。背景照片不会写入预设。')}
                  </small>
                </>
              )}
            </Fold>
          )}
          {colorful && (
            <Fold title="证件照换背景">
              {swatches(colors)}
              <ColorValue
                name="底色"
                value={settings.color}
                change={(color) => update({ color }, '自定义底色')}
              />
              {settings.mode === 'gradient' && (
                <>
                  <ColorValue
                    name="渐变色"
                    value={settings.second}
                    change={(second) => update({ second }, '渐变色')}
                  />
                  {slider('angle', '渐变角度', -180, 180)}
                </>
              )}
              <div className="mask-tools">
                <button
                  onClick={() => {
                    if (!stored && favorite.length >= 6) {
                      say(tr('最多收藏 6 个底色，请先取消一个收藏'))
                      return
                    }
                    const colors = stored
                      ? favorite.filter((c) => c !== settings.color)
                      : [...favorite, settings.color]
                    localStorage.setItem('backdrop-colors', JSON.stringify(colors))
                    setFavorite(colors)
                    say('')
                  }}
                >
                  <Star size={14} fill={stored ? 'currentColor' : 'none'} />
                  {stored ? tr('取消收藏') : tr('收藏颜色')}
                </button>
                {'EyeDropper' in window && (
                  <button
                    onClick={async () => {
                      try {
                        const { sRGBHex } = await new (
                          window as unknown as {
                            EyeDropper: new () => { open: () => Promise<{ sRGBHex: string }> }
                          }
                        ).EyeDropper().open()
                        update({ color: sRGBHex.toLowerCase() }, '吸取底色')
                      } catch {}
                    }}
                  >
                    <Pipette size={14} />
                    {tr('吸管取色')}
                  </button>
                )}
              </div>
              {notice && <small>{tr(notice)}</small>}
              {swatches(favorite)}
            </Fold>
          )}
          {mode === 'blur' && <Fold title="背景虚化">{slider('blur', '虚化强度')}</Fold>}
          {mode === 'transparent' && (
            <p className="muted-note">{tr('导出自动使用 PNG，保留透明度。灰色棋盘格只在预览中显示。')}</p>
          )}
          <Fold
            title="边缘调整"
            actions={
              <button
                className="reset"
                title={tr('重置边缘')}
                onClick={() => {
                  const { edge, softness, clean }: BackgroundSettings = backgroundDefaults
                  update({ edge, softness, clean }, '重置边缘')
                }}
              >
                <RotateCcw size={13} />
              </button>
            }
          >
            {slider('edge', '收缩扩展', -100)}
            {slider('softness', '边缘羽化')}
            {slider('clean', '去除杂色')}
            <MaskTools layer="background" controls={props} />
          </Fold>
        </>
      )}
    </div>
  )
}
