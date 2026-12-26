import { useEffect, useRef, useState } from 'react'
import { Check, X } from 'lucide-react'
import { groups, keys, labels, isManual, type Key, type Photo, type Preset } from '../../core/model'
import type { Effects } from './recipe'
import { regionConfig } from '../../engine/masks/semantic'
import { backdropConfig } from '../../engine/masks/background'
import { portraitKeys, pairs, keyNames } from '../../engine/portrait/types'
import { selectPortrait } from '../../engine/portrait/settings'
import { hasDevelop } from '../../engine/develop/settings'
import { hasFinish } from '../../engine/finishing/settings'
import { transferable } from '../../engine/layerGeometry'
import { lensConfig } from '../../engine/depth/lens'
import { guardConfig } from '../../engine/guard/mask'
import { lightingConfig } from '../../engine/lighting/settings'
import { checkPresetName } from '../presets/save'
import './sync.css'

const extra = [
  ['finish', '后调色', '包含独立影调、色阶、颜色分级、可选颜色和校准。保留前面的基础调色。'],
  ['develop', '调色细节', '降噪、锐化、纹理、清晰度和去除薄雾，RAW 解码设置仅应用于兼容原片。'],
  ['guard', '液化背景修复', '在目标照片分离人物，保留目标原有的冻结区。'],
  ['lighting', '光影重塑', '同步灯光配置，并按需重新计算每张照片的深度和选区。'],
  ['lens', '镜头虚化', '自动对焦将重新定位主体。手动焦点按相对景深同步，不复制笔刷。'],
] as const
type Extra = (typeof extra)[number][0]

type Props = {
  save: boolean
  paste?: boolean
  presets?: Preset[]
  layersOnly?: boolean
  photos: Photo[]
  current: Photo
  selected: string[]
  onSave: (preset: Preset) => void
  onSync: (
    ids: string[],
    fields: Key[],
    protect: boolean,
    withMixer: boolean,
    withCurves: boolean,
    withLocal: boolean,
    withLayers: boolean,
    effects: Effects,
  ) => void
  onClose: () => void
}

export default function SyncDialog({
  save,
  paste = false,
  presets,
  layersOnly = false,
  photos,
  current,
  selected,
  onSave,
  onSync,
  onClose,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const values = current.edit.values
  const adjusted = keys.filter((key) => values[key] !== 0)
  const portrait = current.edit.portrait
  const available = portraitKeys.filter(
    (k) => portrait?.values[k] !== undefined || portrait?.manual.includes(k),
  )
  const active = available.filter(
    (k) =>
      portrait?.values[k] ||
      (pairs[k] && portrait?.values[pairs[k]!]) ||
      portraitKeys.some((left) => pairs[left] === k && portrait?.values[left]),
  )
  const [beauty, setBeauty] = useState(layersOnly ? [] : active)
  const [fields, setFields] = useState(layersOnly ? [] : adjusted)
  const [withMixer, setMixer] = useState(!layersOnly && !!current.edit.mixer)
  const [withCurves, setCurves] = useState(!layersOnly && !!current.edit.curves)
  const [withLut, setLut] = useState(!layersOnly && !!current.edit.lut)
  const [withDetail, setDetail] = useState(!layersOnly && !!current.edit.detail)
  const extras = extra.filter(([key]) => !!current.edit[key])
  const activeExtras = extras
    .filter(([key]) =>
      key === 'finish'
        ? hasFinish(current.edit.finish)
        : key === 'develop'
          ? hasDevelop(current.edit.develop)
          : current.edit[key]?.enabled,
    )
    .map(([key]) => key)
  const [included, setIncluded] = useState<Extra[]>(layersOnly ? [] : activeExtras)
  const [withTone, setTone] = useState(!layersOnly && !!current.edit.complexion?.strength)
  const [withRegions, setRegions] = useState(!layersOnly && !!current.edit.semantic)
  const customBackground = current.edit.background?.mode === 'image'
  const shareBackground = !!current.edit.background && !customBackground
  const [withBackground, setBackground] = useState(!layersOnly && shareBackground)
  const [append, setAppend] = useState(false)
  const [withLocal, setLocal] = useState(false)
  const hasArtwork = !!current.edit.layers?.some(transferable)
  const [withLayers, setLayers] = useState(layersOnly && hasArtwork)
  const [targets, setTargets] = useState(() => new Set(selected))
  const [protect, setProtect] = useState(true)
  const [name, setName] = useState('')
  const nameInfo = checkPresetName(name, presets)
  const title = save ? '保存新预设' : paste ? '粘贴修图效果' : '同步到选中图片'
  const candidates = photos.filter((photo) => photo.id !== current.id)
  const chosen = candidates.filter((photo) => targets.has(photo.id))
  const conflicts = chosen.filter(
    (photo) =>
      photo.edit.portrait?.manual.some((k) => beauty.includes(k)) ||
      photo.edit.manual.some((key) => fields.includes(key)) ||
      (withMixer && photo.edit.manualMixer) ||
      (withCurves && photo.edit.manualCurves) ||
      (photo.edit.repair?.manual && (beauty.includes('acne') || beauty.includes('spots'))) ||
      included.some((key) => isManual(photo.edit, key)) ||
      (withDetail && isManual(photo.edit, 'detail')) ||
      (withLut && isManual(photo.edit, 'lut')) ||
      (withTone && isManual(photo.edit, 'complexion')) ||
      (withRegions && !append && isManual(photo.edit, 'semantic')) ||
      (withBackground && isManual(photo.edit, 'background')) ||
      (withLocal && isManual(photo.edit, 'local')) ||
      (withLayers && isManual(photo.edit, 'layers')),
  )
  const count =
    fields.length +
    beauty.length +
    Number(withMixer) +
    Number(withCurves) +
    Number(withLocal) +
    Number(withDetail) +
    included.length +
    Number(withLut) +
    Number(withTone) +
    Number(withRegions) +
    Number(withBackground) +
    Number(withLayers)
  const valid = count > 0 && (save ? !!nameInfo.name : chosen.length > 0)

  useEffect(() => {
    const node = dialog.current
    node?.showModal()
    input.current?.focus()
    return () => node?.close()
  }, [])

  function toggleFields(group: Key[], checked: boolean) {
    setFields((previous) => keys.filter((key) => (group.includes(key) ? checked : previous.includes(key))))
  }

  function toggleTarget(id: string) {
    setTargets((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function submit() {
    if (!valid) return
    const params = beauty.length ? selectPortrait(portrait!.values, beauty) : undefined
    const effects: Effects = {}
    if (params) effects.portrait = params
    if (params && (params.acne !== undefined || params.spots !== undefined)) {
      const repair = current.edit.repair
      effects.repair = repair
        ? { mode: repair.mode, protect: repair.protect }
        : { mode: 'classic', protect: true }
    }
    if (withTone && current.edit.complexion) {
      const { strength, texture } = current.edit.complexion
      effects.complexion = { strength, texture }
    }
    const { lighting, lens, guard, develop, finish } = current.edit
    if (included.includes('finish') && finish) effects.finish = finish
    if (included.includes('lighting') && lighting) effects.lighting = lightingConfig(lighting)
    if (included.includes('lens') && lens) effects.lens = lensConfig(lens)
    if (included.includes('guard') && guard) effects.guard = guardConfig(guard)
    if (included.includes('develop') && develop) effects.develop = { ...develop }
    if (withDetail) effects.detail = current.edit.detail
    if (withLut) effects.lut = current.edit.lut
    if (withRegions && current.edit.semantic)
      effects.semantic = current.edit.semantic.layers.map(regionConfig)
    if (withBackground && current.edit.background && (!customBackground || !save)) {
      effects.background = backdropConfig(current.edit.background)
      if (customBackground && !save) effects.backdropImage = current.edit.background.image
    }
    if (save) {
      const preset: Preset = { name: nameInfo.name, values: {}, ...effects }
      if (withMixer) preset.mixer = current.edit.mixer
      if (withCurves) preset.curves = current.edit.curves
      for (const key of fields) preset.values[key] = values[key]
      if (fields.includes('exposure') && current.edit.softExposure) preset.softExposure = true
      onSave(preset)
    } else {
      onSync(
        chosen.map((photo) => photo.id),
        fields,
        protect,
        withMixer,
        withCurves,
        withLocal,
        withLayers,
        { ...effects, append },
      )
    }
  }

  return (
    <dialog
      className="sy-dialog"
      ref={dialog}
      aria-label={title}
      onKeyDown={(e) => e.stopPropagation()}
      onKeyUp={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <header className="sy-header">
        <strong>{title}</strong>
        <button aria-label="关闭" onClick={onClose}>
          <X size={17} />
        </button>
      </header>
      <div className="sy-content">
        {save ? (
          <>
            <label className="sy-name">
              预设名称
              <input
                type="text"
                ref={input}
                aria-label="预设名称"
                aria-describedby={nameInfo.error || nameInfo.notice ? 'sy-preset-note' : undefined}
                aria-invalid={!!nameInfo.error}
                value={name}
                maxLength={20}
                placeholder="输入预设名称"
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit()
                }}
              />
            </label>
            {(nameInfo.error || nameInfo.notice) && (
              <p className="lb-save-note" id="sy-preset-note" role={nameInfo.error ? 'alert' : 'status'}>
                {nameInfo.error ?? nameInfo.notice}
              </p>
            )}
          </>
        ) : (
          <section aria-label="选择目标照片">
            <div className="sy-row">
              <span className="sy-source" title={current.name}>
                {paste ? '已复制' : '样片'}　{current.name}
              </span>
              <span className="sy-count">
                目标 {chosen.length} / {candidates.length} 张
              </span>
              <button
                disabled={!candidates.length}
                onClick={() =>
                  setTargets(
                    chosen.length === candidates.length ? new Set() : new Set(candidates.map((p) => p.id)),
                  )
                }
              >
                {candidates.length && chosen.length === candidates.length ? '取消全选' : '全选照片'}
              </button>
            </div>
            <div
              className="sy-strip"
              onWheel={(e) => {
                if (!e.deltaX && e.currentTarget.scrollWidth > e.currentTarget.clientWidth) {
                  e.currentTarget.scrollLeft += e.deltaY
                }
              }}
            >
              {!candidates.length && <small>请先向项目添加其他照片</small>}
              {candidates.map((photo) => (
                <button
                  key={photo.id}
                  aria-pressed={targets.has(photo.id)}
                  title={photo.name}
                  aria-label={photo.name}
                  onClick={() => toggleTarget(photo.id)}
                >
                  <img src={photo.thumb} alt="" loading="lazy" draggable={false} />
                  {targets.has(photo.id) && <Check size={14} strokeWidth={3} />}
                </button>
              ))}
            </div>
          </section>
        )}
        <div className="sy-row">
          <span>
            {save ? '预设参数' : paste ? '粘贴参数' : '同步参数'} <small>已选 {count} 项</small>
          </span>
          <button
            onClick={() => {
              setIncluded(extras.map(([key]) => key))
              setBeauty(available)
              setFields(keys)
              setLut(!!current.edit.lut)
              setTone(!!current.edit.complexion?.strength)
              setRegions(!!current.edit.semantic)
              setBackground(shareBackground)
              setDetail(!!current.edit.detail)
              setLocal(!save && !!current.edit.local)
              setLayers(!save && hasArtwork)
              setCurves(!!current.edit.curves)
              setMixer(!!current.edit.mixer)
            }}
          >
            全选
          </button>
          <button
            onClick={() => {
              setIncluded(activeExtras)
              setBeauty(active)
              setFields(adjusted)
              setLut(!!current.edit.lut)
              setTone(!!current.edit.complexion?.strength)
              setRegions(!!current.edit.semantic)
              setBackground(shareBackground)
              setDetail(!!current.edit.detail)
              setLocal(!save && !!current.edit.local)
              setLayers(!save && hasArtwork)
              setCurves(!!current.edit.curves)
              setMixer(!!current.edit.mixer)
            }}
          >
            已调整
          </button>
          <button
            onClick={() => {
              setIncluded([])
              setBeauty([])
              setFields([])
              setLut(false)
              setTone(false)
              setRegions(false)
              setBackground(false)
              setDetail(false)
              setLocal(false)
              setLayers(false)
              setCurves(false)
              setMixer(false)
            }}
          >
            清空
          </button>
        </div>
        <div className="sy-table">
          {groups.map((group) => {
            const checked = group.keys.filter((key) => fields.includes(key)).length
            return (
              <div className="sy-group" key={group.title}>
                <label className="sy-title">
                  <input
                    type="checkbox"
                    checked={checked === group.keys.length}
                    ref={(node) => {
                      if (node) node.indeterminate = checked > 0 && checked < group.keys.length
                    }}
                    onChange={(e) => toggleFields(group.keys, e.target.checked)}
                  />
                  {group.title}
                </label>
                <div className="sy-options">
                  {group.keys.map((key) => (
                    <label
                      key={key}
                      title={
                        key === 'exposure'
                          ? current.edit.softExposure
                            ? '同时使用柔和曝光'
                            : '同时使用线性曝光'
                          : undefined
                      }
                    >
                      <input
                        type="checkbox"
                        aria-label={labels[key]}
                        checked={fields.includes(key)}
                        onChange={(e) => toggleFields([key], e.target.checked)}
                      />
                      {labels[key]}
                      <small>
                        {values[key] > 0 ? '+' : ''}
                        {values[key]}
                      </small>
                    </label>
                  ))}
                </div>
              </div>
            )
          })}
          {available.length > 0 && (
            <div className="sy-group">
              <label className="sy-title">
                <input
                  type="checkbox"
                  checked={beauty.length === available.length}
                  ref={(node) => {
                    if (node) node.indeterminate = beauty.length > 0 && beauty.length < available.length
                  }}
                  onChange={(e) => setBeauty(e.target.checked ? available : [])}
                />
                人像精修
              </label>
              <div className="sy-options">
                {available.map((k) => (
                  <label key={k}>
                    <input
                      type="checkbox"
                      aria-label={keyNames[k]}
                      checked={beauty.includes(k)}
                      onChange={(e) =>
                        setBeauty(e.target.checked ? [...beauty, k] : beauty.filter((v) => v !== k))
                      }
                    />
                    {keyNames[k]}
                    {pairs[k] ? ' · 左' : ''}
                    <small>{portrait?.values[k] ?? 0}</small>
                  </label>
                ))}
              </div>
            </div>
          )}
          {extras.map(([key, label, hint]) => (
            <div key={key} className="sy-group">
              <label className="sy-title">
                <input
                  type="checkbox"
                  checked={included.includes(key)}
                  onChange={(e) =>
                    setIncluded(e.target.checked ? [...included, key] : included.filter((k) => k !== key))
                  }
                />
                {label}
              </label>
              <div className="sy-desc">{hint}</div>
            </div>
          ))}
          {!!current.edit.complexion?.strength && (
            <div className="sy-group">
              <label className="sy-title">
                <input type="checkbox" checked={withTone} onChange={(e) => setTone(e.target.checked)} />
                AI 匀肤
              </label>
              <div className="sy-desc">
                匀肤强度 {current.edit.complexion.strength} · 肌理保留 {current.edit.complexion.texture}
              </div>
            </div>
          )}
          {current.edit.lut && (
            <div className="sy-group">
              <label className="sy-title">
                <input type="checkbox" checked={withLut} onChange={(e) => setLut(e.target.checked)} />
                滤镜
              </label>
              <div className="sy-desc">
                {current.edit.lut.name} · {current.edit.lut.strength}%
              </div>
            </div>
          )}
          {current.edit.semantic && (
            <div className="sy-group">
              <label className="sy-title">
                <input type="checkbox" checked={withRegions} onChange={(e) => setRegions(e.target.checked)} />
                智能选区
              </label>
              <div className="sy-desc">
                在目标照片重新分区，不复制笔刷
                {!save && (
                  <select
                    aria-label="智能选区合并方式"
                    value={append ? 'add' : 'replace'}
                    onChange={(e) => setAppend(e.target.value === 'add')}
                  >
                    <option value="replace">替换</option>
                    <option value="add">叠加</option>
                  </select>
                )}
              </div>
            </div>
          )}
          {current.edit.detail && (
            <div className="sy-group">
              <label className="sy-title">
                <input type="checkbox" checked={withDetail} onChange={(e) => setDetail(e.target.checked)} />
                {current.edit.detail.model === 'bicubic' ? '经典放大' : 'AI 超清'}
              </label>
              <div className="sy-desc">
                导出 2 倍 ·{' '}
                {current.edit.detail.model === 'bicubic'
                  ? '经典插值'
                  : current.edit.detail.regions
                    ? '分区增强'
                    : '全图 ' + current.edit.detail.strength + '%'}
              </div>
            </div>
          )}
          {current.edit.background && (
            <div className="sy-group">
              <label className="sy-title">
                <input
                  type="checkbox"
                  disabled={customBackground && save}
                  checked={withBackground}
                  onChange={(e) => setBackground(e.target.checked)}
                />
                背景
              </label>
              <div className="sy-desc">
                {customBackground
                  ? save
                    ? '自定义图片仅留在项目中，无法存入预设。'
                    : '勾选后同时复制自定义背景图片，人物边缘单独计算。'
                  : '使用目标照片的人物边缘和当前换底设置'}
              </div>
            </div>
          )}
          {!save && current.edit.local && (
            <div className="sy-group">
              <label className="sy-title">
                <input type="checkbox" checked={withLocal} onChange={(e) => setLocal(e.target.checked)} />
                局部
              </label>
              <div>同步蒙版及其调整，保留画面相对位置</div>
            </div>
          )}
          {!save && !!current.edit.layers?.length && (
            <div className="sy-group">
              <label className="sy-title">
                <input
                  type="checkbox"
                  checked={withLayers}
                  disabled={!hasArtwork}
                  onChange={(e) => setLayers(e.target.checked)}
                />
                图层
              </label>
              <div>
                {hasArtwork
                  ? '同步文字、水印和独立物件。取消保护只替换这些图层，各张照片的贴合图层保留。'
                  : '贴合图层只用于当前照片，无法跨照片同步。'}
              </div>
            </div>
          )}
          {current.edit.curves && (
            <div className="sy-group">
              <label className="sy-title">
                <input type="checkbox" checked={withCurves} onChange={(e) => setCurves(e.target.checked)} />
                曲线
              </label>
              <div>RGB 及各通道控制点</div>
            </div>
          )}
          {current.edit.mixer && (
            <div className="sy-group">
              <label className="sy-title">
                <input type="checkbox" checked={withMixer} onChange={(e) => setMixer(e.target.checked)} />
                HSL
              </label>
              <div className="sy-options">全部色相、饱和度和明度调整</div>
            </div>
          )}
        </div>
        <small className="sy-hint">
          {!count
            ? '请勾选至少一项参数。单人调整和手动修补仅保留在当前照片。'
            : fields.some((k) => values[k] === 0) || beauty.some((k) => !portrait?.values[k])
              ? '勾选值为 0 的参数会将该项设为 0。'
              : '同步所有人参数和所选祛瑕方式。单人调整、笔刷、裁剪、液化和点修留在本张。'}
        </small>
      </div>
      <footer className="sy-footer">
        {!save && (
          <div>
            <label>
              <input type="checkbox" checked={protect} onChange={(e) => setProtect(e.target.checked)} />
              保留单张手动调整
            </label>
            {conflicts.length > 0 && (
              <small className={protect ? '' : 'sy-warning'}>
                {protect ? '将跳过' : '将覆盖'} {conflicts.length} 张照片中手动改过的参数
              </small>
            )}
          </div>
        )}
        <button className="sy-cancel" onClick={onClose}>
          取消
        </button>
        <button className="sy-confirm" disabled={!valid} onClick={submit}>
          {save ? '保存' : (paste ? '粘贴至 ' : '同步至 ') + chosen.length + ' 张'}
        </button>
      </footer>
    </dialog>
  )
}
