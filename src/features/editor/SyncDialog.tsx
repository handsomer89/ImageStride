import { tr } from '../../i18n/index'
import { toolLabel, toolList } from './toolLabels'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, X } from 'lucide-react'
import { groups, keys, labels, isManual, sizeOf, type Key, type Photo, type Preset } from '../../core/model'
import type { Effects } from './recipe'
import { backdropConfig } from '../../engine/masks/background'
import { hasRegion } from '../../engine/masks/semantic'
import { portraitKeys, pairs, keyNames } from '../../engine/portrait/types'
import { selectPortrait, type Person } from '../../engine/portrait/settings'
import { hasDevelop } from '../../engine/develop/settings'
import { hasFinish } from '../../engine/finishing/settings'
import { transferable } from '../../engine/layerGeometry'
import { lensConfig } from '../../engine/depth/lens'
import { guardConfig } from '../../engine/guard/mask'
import { lightingConfig } from '../../engine/lighting/settings'
import { garmentConfig, hasGarment } from '../../engine/garment/settings'
import { checkPresetName } from '../presets/save'
import { captureSource, defaultSource, recipeSources } from '../presets/subjectChoices'
import { ChoiceGroup, RegionChecks } from '../presets/ChoiceGroup'
import { portraitChoices, regionChoices, selectRegions } from '../presets/choiceGroups'
import SubjectPicker from '../presets/SubjectPicker'
import { presetIncludes } from '../../core/presets/capture'
import { hasSingleLeft, portraitPresetGroups } from '../../core/presets/sections'
import { captureRatio, ratioLabel } from '../../core/presets/cropRatio'
import './sync.css'

const extra = [
  ['finish', '后调色', '包含独立影调、色阶、颜色分级、可选颜色和校准。保留前面的基础调色。'],
  ['develop', '调色细节', '降噪、锐化、纹理、清晰度和去除薄雾，RAW 解码设置仅应用于兼容原片。'],
  ['garment', '衣物精修', '在新照片上重新识别衣物，保留去皱、织物细节和衣物调色，跳过手绘修正。'],
  ['guard', '液化背景修复', '在目标照片分离人物，保留目标原有的冻结区。'],
  ['lighting', '光影重塑', '同步灯光配置，并按需重新计算每张照片的深度和选区。'],
  ['lens', '镜头虚化', '自动对焦将重新定位主体。手动焦点按相对景深同步，不复制笔刷。'],
] as const
type Extra = (typeof extra)[number][0]

type Props = {
  save: boolean
  selectedPerson?: Person
  original?: HTMLCanvasElement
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
  selectedPerson,
  original,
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
  const { width, height } = sizeOf(current, false)
  const aspect = width / height
  const cropRatio = captureRatio(aspect, current.edit.crop)
  const [withCrop, setCrop] = useState(false)
  const sources = useMemo(
    () => (save ? recipeSources(current.edit, aspect) : []),
    [save, current.edit, aspect],
  )
  const [source, pickSource] = useState(() => defaultSource(sources, selectedPerson))
  const capture = useMemo(
    () => (save ? captureSource(current.edit, aspect, sources[source]) : undefined),
    [save, current.edit, aspect, sources, source],
  )
  const recipe = capture?.preset
  const values = { ...current.edit.values, ...recipe?.values }
  const adjusted = keys.filter((key) => (recipe ? recipe.values[key] !== undefined : values[key] !== 0))
  const [onlyAdjusted, showAdjusted] = useState(save && !!recipe && !!presetIncludes(recipe).length)
  const {
    values: faceValues,
    available,
    active,
  } = useMemo(() => portraitChoices(current.edit.portrait, recipe), [current.edit.portrait, recipe])
  const complexion = save ? recipe?.complexion : current.edit.complexion
  const [beauty, setBeauty] = useState(layersOnly ? [] : active)
  const [fields, setFields] = useState(layersOnly ? [] : adjusted)
  const effectSource = recipe ?? current.edit
  const [withMixer, setMixer] = useState(!layersOnly && !!effectSource.mixer)
  const [withCurves, setCurves] = useState(!layersOnly && !!effectSource.curves)
  const [withLut, setLut] = useState(!layersOnly && !!effectSource.lut)
  const [withDetail, setDetail] = useState(!layersOnly && !!effectSource.detail)
  const extras = extra.filter(([key]) => !!effectSource[key])
  const activeExtras = extras
    .filter(([key]) =>
      recipe
        ? !!recipe[key]
        : key === 'garment'
          ? hasGarment(current.edit.garment)
          : key === 'finish'
            ? hasFinish(current.edit.finish)
            : key === 'develop'
              ? hasDevelop(current.edit.develop)
              : current.edit[key]?.enabled,
    )
    .map(([key]) => key)
  const [included, setIncluded] = useState<Extra[]>(layersOnly ? [] : activeExtras)
  const toneAvailable = !!complexion && (save || !!complexion.strength)
  const [withTone, setTone] = useState(!layersOnly && toneAvailable)
  const regions = useMemo(
    () => regionChoices(current.edit.semantic?.layers, save),
    [current.edit.semantic, save],
  )
  const allRegions = regions.map((region) => region.index)
  const [selectedRegions, setRegions] = useState(layersOnly ? [] : allRegions)
  const withRegions = selectedRegions.length > 0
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
  const title = save ? '保存新预设' : paste ? '粘贴修图效果' : '批量同步设置'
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
      (withCrop && isManual(photo.edit, 'crop')) ||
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
    Number(withCrop) +
    Number(withDetail) +
    included.length +
    Number(withLut) +
    Number(withTone) +
    selectedRegions.length +
    Number(withBackground) +
    Number(withLayers)
  const valid = count > 0 && (save ? !!nameInfo.name : chosen.length > 0)
  const visibleBeauty = onlyAdjusted
    ? available.filter((k) => active.includes(k) || beauty.includes(k))
    : available

  function selectSource(index: number) {
    if (index === source) return
    const next = captureSource(current.edit, aspect, sources[index]).preset
    const skin = groups[4].keys
    setFields((prev) =>
      keys.filter((k) => (skin.includes(k) ? next.values[k] !== undefined : prev.includes(k))),
    )
    setBeauty(portraitKeys.filter((k) => next.portrait?.[k] !== undefined))
    setTone(!!next.complexion)
    pickSource(index)
  }

  useEffect(() => {
    const node = dialog.current
    node?.showModal()
    input.current?.focus()
    return () => node?.close()
  }, [])

  function toggleFields(group: Key[], checked: boolean) {
    setFields((previous) => keys.filter((key) => (group.includes(key) ? checked : previous.includes(key))))
  }

  function chooseEffects(mode: 'all' | 'adjusted' | 'none') {
    const on = mode !== 'none'
    const all = mode === 'all'
    if (all) showAdjusted(false)
    else if (on && recipe) showAdjusted(!!presetIncludes(recipe).length)
    setIncluded(!on ? [] : all ? extras.map(([key]) => key) : activeExtras)
    setBeauty(!on ? [] : all ? available : active)
    setFields(!on ? [] : all ? keys : adjusted)
    setRegions(
      !on
        ? []
        : all
          ? allRegions
          : regions.filter(({ settings }) => hasRegion(settings)).map(({ index }) => index),
    )
    setLut(on && !!effectSource.lut)
    setTone(on && toneAvailable)
    setBackground(on && shareBackground)
    setCrop(all && !!cropRatio)
    setDetail(on && !!effectSource.detail)
    setLocal(on && !save && !!current.edit.local)
    setLayers(on && !save && hasArtwork)
    setCurves(on && !!effectSource.curves)
    setMixer(on && !!effectSource.mixer)
  }

  function toggleTarget(id: string) {
    setTargets((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function selectedEffects(): Effects {
    const params = beauty.length ? selectPortrait(faceValues, beauty) : undefined
    const effects: Effects = {}
    if (params) effects.portrait = params
    if (params && (params.acne !== undefined || params.spots !== undefined)) {
      const repair = recipe?.repair ?? current.edit.repair
      effects.repair = repair
        ? { mode: repair.mode, protect: repair.protect }
        : { mode: 'classic', protect: true }
    }
    if (withTone && complexion) {
      const { strength, texture } = complexion
      effects.complexion = { strength, texture }
    }
    const { lighting, lens, guard, develop, finish } = current.edit
    if (included.includes('finish') && finish) effects.finish = recipe?.finish ?? finish
    if (included.includes('lighting') && lighting)
      effects.lighting = recipe?.lighting ?? lightingConfig(lighting)
    if (included.includes('lens') && lens) effects.lens = recipe?.lens ?? lensConfig(lens)
    if (included.includes('guard') && guard) effects.guard = recipe?.guard ?? guardConfig(guard)
    if (included.includes('develop') && develop) effects.develop = recipe?.develop ?? { ...develop }
    if (included.includes('garment') && current.edit.garment)
      effects.garment = recipe?.garment ?? garmentConfig(current.edit.garment)
    if (withCrop && cropRatio) effects.cropRatio = cropRatio
    if (withDetail) effects.detail = effectSource.detail
    if (withLut) effects.lut = effectSource.lut
    if (withRegions) effects.semantic = selectRegions(regions, selectedRegions)
    if (withBackground && current.edit.background && (!customBackground || !save)) {
      effects.background = backdropConfig(current.edit.background)
      if (customBackground && !save) effects.backdropImage = current.edit.background.image
    }
    return effects
  }
  function selectedPreset() {
    const preset: Preset = { name: nameInfo.name, values: {}, ...selectedEffects() }
    if (withMixer) preset.mixer = effectSource.mixer
    if (withCurves) preset.curves = effectSource.curves
    for (const key of fields) preset.values[key] = values[key]
    if (fields.includes('exposure') && current.edit.softExposure) preset.softExposure = true
    if (hasSingleLeft(preset.portrait)) preset.independentSides = true
    return preset
  }
  const summary = save ? presetIncludes(selectedPreset()) : []
  function submit() {
    if (!valid) return
    if (save) {
      onSave(selectedPreset())
    } else {
      onSync(
        chosen.map((photo) => photo.id),
        fields,
        protect,
        withMixer,
        withCurves,
        withLocal,
        withLayers,
        { ...selectedEffects(), append: withRegions && append },
      )
    }
  }

  return (
    <dialog
      className="sy-dialog"
      ref={dialog}
      aria-label={tr(title)}
      onKeyDown={(e) => e.stopPropagation()}
      onKeyUp={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <header className="sy-header">
        <strong>{tr(title)}</strong>
        <button aria-label={tr('关闭')} onClick={onClose}>
          <X size={17} />
        </button>
      </header>
      <div className="sy-content">
        {save ? (
          <>
            <label className="sy-name">
              {tr('预设名称')}
              <input
                type="text"
                ref={input}
                aria-label={tr('预设名称')}
                aria-describedby={nameInfo.error || nameInfo.notice ? 'sy-preset-note' : undefined}
                aria-invalid={!!nameInfo.error}
                value={name}
                maxLength={20}
                placeholder={tr('输入预设名称')}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit()
                }}
              />
            </label>
            {(nameInfo.error || nameInfo.notice) && (
              <p className="lb-save-note" id="sy-preset-note" role={nameInfo.error ? 'alert' : 'status'}>
                {tr(nameInfo.error) ?? tr(nameInfo.notice)}
              </p>
            )}
            <SubjectPicker choices={sources} index={source} select={selectSource} image={original} />
            <div className="sy-summary" role="status">
              <strong>{summary.length ? tr('已包含 {0} 组效果', summary.length) : tr('尚未选择效果')}</strong>
              <span>{summary.length ? toolList(summary) : tr('可先修图，或手动勾选需要保存的参数。')}</span>
            </div>
          </>
        ) : (
          <section aria-label={tr('选择目标照片')}>
            <div className="sy-row">
              <span className="sy-source" title={current.name}>
                {paste ? tr('已复制') : tr('样片')}　{current.name}
              </span>
              <span className="sy-count">
                {tr('目标 {0} / {1} 张', chosen.length, candidates.length)}
              </span>
              <button
                disabled={!candidates.length}
                onClick={() =>
                  setTargets(
                    chosen.length === candidates.length ? new Set() : new Set(candidates.map((p) => p.id)),
                  )
                }
              >
                {candidates.length && chosen.length === candidates.length ? tr('取消全选') : tr('全选照片')}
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
              {!candidates.length && <small>{tr('请先向项目添加其他照片')}</small>}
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
            {save ? tr('预设参数') : paste ? tr('粘贴参数') : tr('同步参数')} <small>{tr('已选 {0} 项', count)}</small>
          </span>
          {save && (
            <label className="sy-filter">
              <input
                type="checkbox"
                checked={onlyAdjusted}
                onChange={(e) => showAdjusted(e.target.checked)}
              />
              {tr('仅看已调')}
            </label>
          )}
          <button onClick={() => chooseEffects('all')}>{tr('全选')}</button>
          <button
            title={save ? tr('恢复全部已调的可复用效果') : tr('选择已调整的项目')}
            onClick={() => chooseEffects('adjusted')}
          >
            {save ? tr('整套已调') : tr('已调整')}
          </button>
          <button onClick={() => chooseEffects('none')}>{tr('清空')}</button>
        </div>
        <div className="sy-table">
          {groups.map((group) => {
            const visible = onlyAdjusted
              ? group.keys.filter((key) => adjusted.includes(key) || fields.includes(key))
              : group.keys
            if (!visible.length) return null
            const checked = visible.filter((key) => fields.includes(key)).length
            return (
              <div className="sy-group" key={group.title}>
                <label className="sy-title">
                  <input
                    type="checkbox"
                    checked={checked === visible.length}
                    ref={(node) => {
                      if (node) node.indeterminate = checked > 0 && checked < visible.length
                    }}
                    onChange={(e) => toggleFields(visible, e.target.checked)}
                  />
                  {tr(group.title)}
                </label>
                <div className="sy-options">
                  {visible.map((key) => (
                    <label
                      key={key}
                      title={
                        key === 'exposure'
                          ? current.edit.softExposure
                            ? tr('同时使用柔和曝光')
                            : tr('同时使用线性曝光')
                          : undefined
                      }
                    >
                      <input
                        type="checkbox"
                        aria-label={tr(labels[key])}
                        checked={fields.includes(key)}
                        onChange={(e) => toggleFields([key], e.target.checked)}
                      />
                      {tr(labels[key])}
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
          {portraitPresetGroups.map((group) => {
            const visible = visibleBeauty.filter((k) => group.keys.includes(k))
            if (!visible.length) return null
            const checked = visible.filter((k) => beauty.includes(k))
            return (
              <ChoiceGroup
                key={group.title}
                title={group.title}
                checked={checked.length}
                total={visible.length}
                summary={toolList(checked.map((k) => keyNames[k] + (pairs[k] ? ' · 左' : ''))) || tr('未选择')}
                toggle={(on) =>
                  setBeauty(available.filter((k) => (visible.includes(k) ? on : beauty.includes(k))))
                }
              >
                <div className="sy-options">
                  {visible.map((k) => (
                    <label key={k}>
                      <input
                        type="checkbox"
                        aria-label={toolLabel(keyNames[k])}
                        checked={beauty.includes(k)}
                        onChange={(e) =>
                          setBeauty(e.target.checked ? [...beauty, k] : beauty.filter((v) => v !== k))
                        }
                      />
                      {toolLabel(keyNames[k])}
                      {pairs[k] ? tr(' · 左') : ''}
                      <small>{faceValues[k] ?? 0}</small>
                    </label>
                  ))}
                </div>
              </ChoiceGroup>
            )
          })}
          {extras
            .filter(([key]) => !onlyAdjusted || activeExtras.includes(key))
            .map(([key, label, hint]) => (
              <div key={key} className="sy-group">
                <label className="sy-title">
                  <input
                    type="checkbox"
                    checked={included.includes(key)}
                    onChange={(e) =>
                      setIncluded(e.target.checked ? [...included, key] : included.filter((k) => k !== key))
                    }
                  />
                  {tr(label)}
                </label>
                <div className="sy-desc">{tr(hint)}</div>
              </div>
            ))}
          {toneAvailable && complexion && (
            <div className="sy-group">
              <label className="sy-title">
                <input type="checkbox" checked={withTone} onChange={(e) => setTone(e.target.checked)} />
                {tr('AI 匀肤')}
              </label>
              <div className="sy-desc">
                {tr('匀肤强度')} {complexion.strength} {tr('· 肌理保留')} {complexion.texture}
              </div>
            </div>
          )}
          {effectSource.lut && (
            <div className="sy-group">
              <label className="sy-title">
                <input type="checkbox" checked={withLut} onChange={(e) => setLut(e.target.checked)} />
                {tr('滤镜')}
              </label>
              <div className="sy-desc">
                {effectSource.lut.name} · {effectSource.lut.strength}%
              </div>
            </div>
          )}
          {!!regions.length && (
            <ChoiceGroup
              title="智能选区"
              checked={selectedRegions.length}
              total={regions.length}
              summary={
                toolList(
                  regions
                    .filter(({ index }) => selectedRegions.includes(index))
                    .map(({ index, target }) => index + 1 + ' ' + toolLabel(target)),
                ) || tr('未选择')
              }
              toggle={(on) => setRegions(on ? allRegions : [])}
              regions
            >
              <RegionChecks choices={regions} selected={selectedRegions} change={setRegions} />
              {!save && (
                <div className="sy-desc">
                  {tr('目标照片的已有选区')}
                  <select
                    aria-label={tr('智能选区合并方式')}
                    disabled={!withRegions}
                    value={append ? 'add' : 'replace'}
                    onChange={(e) => setAppend(e.target.value === 'add')}
                  >
                    <option value="replace">{tr('替换')}</option>
                    <option value="add">{tr('叠加')}</option>
                  </select>
                </div>
              )}
            </ChoiceGroup>
          )}
          {!!cropRatio && (
            <div className="sy-group">
              <label className="sy-title">
                <input type="checkbox" checked={withCrop} onChange={(e) => setCrop(e.target.checked)} />
                {tr('裁剪比例')}
              </label>
              <div className="sy-desc">
                {tr(
                  '{0} · {1}。按目标照片取景，不复制裁剪位置。',
                  toolLabel(ratioLabel(cropRatio)),
                  current.edit.crop ? tr('当前裁剪') : tr('原图比例'),
                )}
              </div>
            </div>
          )}
          {current.edit.detail && (
            <div className="sy-group">
              <label className="sy-title">
                <input type="checkbox" checked={withDetail} onChange={(e) => setDetail(e.target.checked)} />
                {current.edit.detail.model === 'bicubic' ? tr('经典放大') : tr('AI 超清')}
              </label>
              <div className="sy-desc">
                {tr('导出 2 倍 ·')}{' '}
                {current.edit.detail.model === 'bicubic'
                  ? tr('经典插值')
                  : current.edit.detail.regions
                    ? tr('分区增强')
                    : tr('全图 {0}%', current.edit.detail.strength)}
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
                {tr('背景')}
              </label>
              <div className="sy-desc">
                {customBackground
                  ? save
                    ? tr('自定义图片仅留在项目中，无法存入预设。')
                    : tr('勾选后同时复制自定义背景图片，人物边缘单独计算。')
                  : tr('使用目标照片的人物边缘和当前换底设置')}
              </div>
            </div>
          )}
          {!save && current.edit.local && (
            <div className="sy-group">
              <label className="sy-title">
                <input type="checkbox" checked={withLocal} onChange={(e) => setLocal(e.target.checked)} />
                {tr('局部')}
              </label>
              <div>{tr('同步蒙版及其调整，保留画面相对位置')}</div>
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
                {tr('图层')}
              </label>
              <div>
                {hasArtwork
                  ? tr('同步文字、水印和独立物件。取消保护只替换这些图层，各张照片的贴合图层保留。')
                  : tr('贴合图层只用于当前照片，无法跨照片同步。')}
              </div>
            </div>
          )}
          {effectSource.curves && (
            <div className="sy-group">
              <label className="sy-title">
                <input type="checkbox" checked={withCurves} onChange={(e) => setCurves(e.target.checked)} />
                {tr('曲线')}
              </label>
              <div>{tr('RGB 及各通道控制点')}</div>
            </div>
          )}
          {effectSource.mixer && (
            <div className="sy-group">
              <label className="sy-title">
                <input type="checkbox" checked={withMixer} onChange={(e) => setMixer(e.target.checked)} />
                HSL
              </label>
              <div className="sy-options">{tr('全部色相、饱和度和明度调整')}</div>
            </div>
          )}
        </div>
        {save && !!capture?.omissions.length && (
          <p className="sy-omissions">
            <strong>{tr('只留在本张')}</strong>
            {toolList(capture.omissions)}
          </p>
        )}
        <small className="sy-hint">
          {!count
            ? tr('请勾选至少一项参数。')
            : fields.some((k) => values[k] === 0) || beauty.some((k) => !faceValues[k])
              ? tr('勾选值为 0 的参数会将该项设为 0。')
              : save
                ? tr('一款预设可同时保存以上效果。人物定位与智能选区会在新照片上重新计算。')
                : tr('同步所有人参数和所选祛瑕方式。单人调整、笔刷、裁剪位置、手动液化和点修留在本张。')}
        </small>
      </div>
      <footer className="sy-footer">
        {!save && (
          <div>
            <label>
              <input type="checkbox" checked={protect} onChange={(e) => setProtect(e.target.checked)} />
              {tr('保留单张手动调整')}
            </label>
            {conflicts.length > 0 && (
              <small className={protect ? '' : 'sy-warning'}>
                {tr('{0} {1} 张照片中手动改过的参数', protect ? tr('将跳过') : tr('将覆盖'), conflicts.length)}
              </small>
            )}
          </div>
        )}
        <button className="sy-cancel" onClick={onClose}>
          {tr('取消')}
        </button>
        <button className="sy-confirm" disabled={!valid} onClick={submit}>
          {save ? tr('保存') : tr('{0}{1} 张', (paste ? tr('粘贴至 ') : tr('同步至 ')), chosen.length)}
        </button>
      </footer>
    </dialog>
  )
}
