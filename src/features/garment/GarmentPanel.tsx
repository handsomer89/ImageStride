import { tr } from '../../i18n/index'
import { useMemo, useState } from 'react'
import { Brush, ChevronDown, RotateCcw, ScanLine, Shirt, ShieldCheck } from 'lucide-react'
import { Fold, Slider } from '../editor/Adjust'
import { MaskTools, type MaskProps } from '../masks/MaskTools'
import { ModelNeeded, useModels } from '../models/ModelCenter'
import { currentPlan } from '../../platform/models'
import { separate } from '../../engine/masks/prepare'
import { objectReady } from '../../engine/masks/objectSelection'
import { landmarksFor } from '../../engine/portrait/learned'
import { keepLandmarks } from '../../engine/portrait/subjects'
import {
  garmentLabels,
  garmentMin,
  defaultDyeHue,
  garmentRanges,
  garmentConfig,
  manualGarment,
  hasGarmentArea,
  hasGarment,
  type GarmentEdit,
  type GarmentSettings,
  type GarmentKey,
  type GarmentRange,
} from '../../engine/garment'
import { defaultDivider, garmentDivider } from '../../engine/garment/divider'
import {
  adjustFold,
  foldStrength,
  matchesGarment,
  parts,
  garmentQuick,
  withGarmentSettings,
  type Band,
  type Part,
} from './controls'
import './garment.css'
import ObjectGuardDialog from './ObjectGuardDialog'

type Props = MaskProps & { embedded?: boolean; onGenerate?: () => void }
const directions = { top: '从上', left: '从左', right: '从右', bottom: '从下' } as const
const dyes = [
  ['正红', 0],
  ['琥珀', 32],
  ['松绿', 154],
  ['湖蓝', defaultDyeHue],
  ['靛蓝', 235],
  ['紫罗兰', 274],
  ['玫红', 335],
] as const

export default function GarmentPanel(props: Props) {
  const {
    edit,
    base,
    original,
    gpu,
    generate,
    open,
    onChange,
    overlay,
    onOverlay,
    setBrush,
    brush,
    onGenerate,
    embedded,
  } = props
  const { state } = useModels()
  const [part, choose] = useState<Part>('整体')
  const [revealPart, reveal] = useState(false)
  const [protecting, setProtecting] = useState(false)
  const canSelectObject = objectReady()
  const value = edit.garment
  const points = edit.portrait?.landmarks
  const showing = typeof overlay === 'object' && overlay.layer === 'garment'
  const canDetect = !!base.semantic?.map || state.segment?.state === 'ready'
  const covered = useMemo(
    () => value && hasGarmentArea(value, points),
    [value?.map, value?.custom, value?.manual, points],
  )
  const divider = garmentDivider(original.width, original.height, value?.divider, points)
  const dividerPosition = value?.divider?.position ?? defaultDivider
  const from = value?.divider?.from ?? 'top'
  const pose = currentPlan().pose
  function cancelMask() {
    if (showing) onOverlay(false)
    if (brush?.layer === 'garment') setBrush(null)
  }
  function commit(garment: GarmentEdit | undefined, title?: string) {
    cancelMask()
    onChange({ ...base, garment }, title)
  }
  function detect(settings?: GarmentSettings, title = '识别衣物') {
    cancelMask()
    void generate(title, async (report) => {
      report('正在本机识别衣物')
      const map = base.semantic?.map ?? (await separate(original, gpu))
      report('正在核对衣物选区')
      const garment = { map, ...settings, ...(value?.divider && { divider: value.divider }) }
      if (!hasGarmentArea(garment, points)) throw Error('未识别到清晰衣物，请用手动选区涂出衣物。')
      return { ...base, garment }
    })
  }
  function manual() {
    const garment = manualGarment(original.width, original.height)
    onChange({ ...base, garment }, '手动选择衣物')
    setBrush({ layer: 'garment', mode: 'add' })
    onOverlay({ layer: 'garment' })
  }
  function protect() {
    if (!value || !covered) return
    if (canSelectObject) {
      cancelMask()
      setProtecting(true)
    } else {
      setBrush({ layer: 'garment', mode: 'remove' })
      onOverlay({ layer: 'garment' })
    }
  }
  function quick(name: string, settings: GarmentSettings) {
    choose('整体')
    if (value) commit(withGarmentSettings(value, settings), name)
    else detect(settings, name)
  }
  function recolour(hue: number, done: boolean) {
    if (!value) return
    commit({ ...value, dyeHue: hue, dye: value.dye || 72 }, done ? '衣物本地换色' : undefined)
  }
  function autoWaist() {
    if (!value) return
    const garment = { ...value, divider: { from } }
    if (divider.hasPose) return commit(garment, '按姿态划分衣物')
    cancelMask()
    void generate('按姿态划分衣物', async (report) => {
      report('正在本机定位肩部和胯部')
      const landmarks = await landmarksFor(original, base, gpu, false, true)
      if (!garmentDivider(original.width, original.height, undefined, landmarks).hasPose)
        throw Error('肩胯未完整入镜，请手动调整分界。')
      return { ...base, garment, portrait: keepLandmarks(base, landmarks) }
    })
  }

  function slider(key: GarmentKey) {
    if (!value) return
    const name = garmentLabels[key]
    return (
      <Slider
        key={key}
        name={name}
        min={garmentMin(key)}
        max={100}
        value={value[key] ?? 0}
        onDrag={(v) => commit({ ...value, [key]: v })}
        onCommit={(v) => commit({ ...value, [key]: v }, name)}
      />
    )
  }
  function fold(band: Band, label: string) {
    if (!value) return
    return (
      <Slider
        key={part + band}
        name={label}
        value={foldStrength(value, part, band)}
        onDrag={(v) => commit(adjustFold(value, part, band, v))}
        onCommit={(v) => commit(adjustFold(value, part, band, v), part + ' · ' + label)}
      />
    )
  }
  function boundary(position: number, done: boolean) {
    if (!value) return
    if (brush?.layer === 'garment') setBrush(null)
    onOverlay(done ? false : { layer: 'garment' })
    onChange({ ...base, garment: { ...value, divider: { from, position } } }, done ? '衣物分界' : undefined)
  }
  function reset() {
    choose('整体')
    commit(undefined, '移除衣物精修')
  }
  const start = (
    <div className="garment-start">
      {!value &&
        (canDetect ? (
          <button className="mask-scan" onClick={() => detect()}>
            <ScanLine size={15} />
            {tr('识别衣物')}
          </button>
        ) : (
          <ModelNeeded ids={['segment']} open={open} title="安装智能选区" />
        ))}
      {!value && (
        <button className="garment-manual" onClick={manual}>
          <Brush size={14} />
          {tr('手动选择衣物')}
        </button>
      )}
      {(canDetect || value) && (
        <div className="garment-quick" role="group" aria-label={tr('衣物快捷方案')}>
          {garmentQuick.map(([name, settings]) => (
            <button
              key={name}
              title={tr('应用「{0}」并替换衣物参数，保留选区', tr(name))}
              aria-pressed={value ? matchesGarment(value, settings) : false}
              onClick={() => quick(name, settings)}
            >
              {tr(name)}
            </button>
          ))}
        </div>
      )}
    </div>
  )
  return (
    <section className={'garment-panel' + (embedded ? ' embedded' : '')} aria-label={tr('衣物精修')}>
      <div className="panel-title">
        <span>
          <Shirt size={16} />
          {tr('衣物精修')}
        </span>
        <button title={tr('移除衣物精修')} aria-label={tr('移除衣物精修')} disabled={!value} onClick={reset}>
          <RotateCcw size={15} />
        </button>
      </div>
      {start}
      {value && (
        <>
          <div className="garment-scope">
            <div className="garment-switch" role="group" aria-label={tr('衣物作用范围')}>
              {(Object.keys(garmentRanges) as GarmentRange[]).map((id) => (
                <button
                  key={id}
                  aria-pressed={(value.range ?? 'all') === id}
                  onClick={() => commit({ ...value, range: id }, '衣物范围 · ' + garmentRanges[id])}
                >
                  {tr(garmentRanges[id])}
                </button>
              ))}
            </div>
            <MaskTools layer="garment" controls={props} />
            {showing && (
              <div className="garment-legend" role="group" aria-label={tr('去皱分区')}>
                {tr('去皱分区')}
                {parts.slice(1).map((name) => (
                  <button
                    key={name}
                    type="button"
                    aria-label={tr('{0}{1}去皱', (name === '上衣' ? tr('红色') : tr('蓝色')), tr(name))}
                    aria-pressed={part === name}
                    onClick={() => {
                      choose(name)
                      reveal(true)
                    }}
                  >
                    <i aria-hidden="true" className={name === '上衣' ? 'upper' : 'lower'} />
                    {tr(name)}
                  </button>
                ))}
                <span>{divider.automatic ? tr('按姿态') : tr(directions[from]) + ' ' + dividerPosition + '%'}</span>
              </div>
            )}
            {covered && (
              <div className="garment-protect">
                <button
                  aria-label={tr('保护手持物')}
                  title={
                    canSelectObject
                      ? tr('点选花束、手袋等物件，从衣物选区中排除')
                      : tr('用擦除画笔保护花束、手袋等物件，无需安装模型')
                  }
                  onClick={protect}
                >
                  <ShieldCheck size={14} />
                  {tr('保护手持物')}<small>{canSelectObject ? tr('点选物件') : tr('画笔擦除')}</small>
                </button>
                {!canSelectObject && (
                  <button
                    title={tr('可选的 SAM 2.1 点选物件，查看后自行决定是否安装')}
                    onClick={() => open(['sam-encoder', 'sam-decoder'])}
                  >
                    {tr('查看点选模型')}
                  </button>
                )}
              </div>
            )}
            {protecting && (
              <ObjectGuardDialog
                source={original}
                garment={value}
                gpu={gpu}
                landmarks={points}
                onClose={() => setProtecting(false)}
                onApply={(next) => {
                  setProtecting(false)
                  commit(next, '衣物 · 保护手持物')
                }}
              />
            )}
            {!covered && <p role="status">{tr('请在画面上涂出衣物，再调节效果。')}</p>}
            {value.manual && <p>{tr('手绘范围没有自动皮肤分区，请避开脸部和双手。')}</p>}
            <div className="garment-links">
              {value.custom && (
                <button
                  title={tr('同时清除手持物保护，恢复最初选区')}
                  onClick={() => commit({ ...value, custom: undefined }, '清除衣物笔画')}
                >
                  {tr('清除笔画')}
                </button>
              )}
              {value.manual && canDetect && (
                <button onClick={() => detect(garmentConfig(value), '改用智能衣物选区')}>{tr('改用智能选区')}</button>
              )}
              {hasGarment(value) && (
                <button onClick={() => commit(withGarmentSettings(value, {}), '重置衣物参数')}>
                  {tr('重置参数')}
                </button>
              )}
            </div>
          </div>
          <Fold title="衣物去皱" reveal={revealPart} onReveal={() => reveal(false)}>
            <div className="garment-switch" role="group" aria-label={tr('去皱部位')}>
              {parts.map((name) => (
                <button key={name} aria-pressed={part === name} onClick={() => choose(name)}>
                  {tr(name)}
                </button>
              ))}
            </div>
            {part !== '整体' && (
              <>
                <div className="garment-divider">
                  <span>{divider.automatic ? tr('按肩胯定位') : tr('手动分界 · {0}', tr(directions[from]))}</span>
                  {divider.automatic && (
                    <button onClick={() => boundary(defaultDivider, true)}>{tr('改为手动')}</button>
                  )}
                  {!divider.automatic && (divider.hasPose || pose) && (
                    <button onClick={autoWaist}>{tr('按姿态分界')}</button>
                  )}
                  {!divider.hasPose && !pose && (
                    <button onClick={() => open(['pose-lite'], 'pose')}>{tr('安装姿态模型')}</button>
                  )}
                  <button
                    aria-pressed={showing}
                    onClick={() => onOverlay(showing ? false : { layer: 'garment' })}
                  >
                    {tr('看分界')}
                  </button>
                </div>
                {!divider.automatic && (
                  <Slider
                    name="分界位置"
                    min={5}
                    max={95}
                    reset={defaultDivider}
                    value={dividerPosition}
                    onDrag={(v) => boundary(v, false)}
                    onCommit={(v) => boundary(v, true)}
                  />
                )}
              </>
            )}
            {fold('both', '去皱强度')}
            <details>
              <summary>
                <ChevronDown size={13} />
                {tr('精细调节')}
              </summary>
              {fold('fine', '细褶皱')}
              {fold('coarse', '粗褶皱')}
              <p>{tr('强度显示所选部位的平均值。拖动主滑杆会统一细、粗褶皱。')}</p>
            </details>
            {slider('texture')}
            {slider('edge')}
          </Fold>
          <Fold title="衣物祛瑕疵">
            {slider('dust')}
            {slider('lint')}
            {slider('sweat')}
          </Fold>
          <Fold title="衣物色彩">
            <details className="garment-dye">
              <summary>
                <ChevronDown size={13} />
                {tr('本地换色')}
                {!!value.dye && (
                  <span style={{ backgroundColor: 'hsl(' + (value.dyeHue ?? defaultDyeHue) + ' 65% 56%)' }} />
                )}
              </summary>
              <div role="group" aria-label={tr('衣物目标颜色')}>
                {dyes.map(([name, hue]) => (
                  <button
                    key={hue}
                    aria-label={tr(name)}
                    aria-pressed={!!value.dye && (value.dyeHue ?? defaultDyeHue) === hue}
                    title={tr(name)}
                    style={{ backgroundColor: 'hsl(' + hue + ' 65% 56%)' }}
                    onClick={() => recolour(hue, true)}
                  />
                ))}
              </div>
              <Slider
                name={garmentLabels.dyeHue}
                min={0}
                max={359}
                reset={defaultDyeHue}
                value={value.dyeHue ?? defaultDyeHue}
                bg="linear-gradient(90deg,#d74d4d,#decb3b,#55ce56,#4dc8c8,#6268dd,#ce59cd,#d74d4d)"
                onDrag={(v) => recolour(v, false)}
                onCommit={(v) => recolour(v, true)}
              />
              {slider('dye')}
              <p>{tr('选色后直接预览。强度归零可恢复原色。')}</p>
            </details>
            {slider('white')}
            {slider('dark')}
            {slider('neutral')}
            {slider('brightness')}
            {slider('saturation')}
          </Fold>
        </>
      )}
      {onGenerate && (
        <div className="garment-flow">
          <button
            className="is-intensive"
            onClick={() => {
              cancelMask()
              onGenerate()
            }}
          >
            <Shirt size={15} />
            {tr('AI 服装换色')}
          </button>
        </div>
      )}
    </section>
  )
}
