import { ModelButton } from '../models/ModelHint'
import { tr } from '../../i18n/index'
import { ScanSearch, Settings2, Columns2 } from 'lucide-react'
import { useSyncExternalStore } from 'react'
import { installed, observeModels, preferred } from '../../platform/models'
import type { Candidate } from '../../engine/generation/compose'
import type { Enhanced } from '../../engine/generation/enhance'
import {
  detailStrength,
  modelTitle,
  sizeText,
  type SuperModel,
  type UpscalePlan,
} from '../../engine/generation/quality'
import type { Size } from '../../engine/generation/geometry'
import {
  backgroundDetailPlan,
  backgroundDetailStatus,
  type BackgroundDetailOptions,
} from './backgroundDetail'

export function autoBackgroundDetail(candidate: Candidate, options: BackgroundDetailOptions) {
  return backgroundDetailPlan(candidate, options, preferred('upscale'))
}

type ToggleProps = Pick<BackgroundDetailOptions, 'enabled' | 'keep' | 'output'> & {
  change: (value: boolean) => void
  disabled: boolean
}

export function BackgroundDetailToggle({ enabled, keep, output, change, disabled }: ToggleProps) {
  const status = useSyncExternalStore(observeModels, () =>
    backgroundDetailStatus({ enabled, keep, output }, preferred('upscale')),
  )
  return (
    <label className="gw-check">
      <input
        type="checkbox"
        aria-label={tr('背景自动超分')}
        aria-description={tr(status)}
        checked={enabled}
        disabled={disabled}
        onChange={(e) => change(e.target.checked)}
      />
      {tr('背景自动超分')}<span>{tr(status)}</span>
    </label>
  )
}

export function preferredDetail(): SuperModel {
  const id = preferred('upscale').selected.id
  if (id === 'quick' && installed('quick')) return 'quick'
  if (installed('detail')) return 'detail'
  if (installed('quick')) return 'quick'
  return id === 'quick' ? 'quick' : 'detail'
}
const preferClassic = () => preferred('upscale').selected.id === 'bicubic'
function useChoice() {
  const model = useSyncExternalStore(observeModels, preferredDetail)
  const classic = useSyncExternalStore(observeModels, preferClassic)
  const ready = useSyncExternalStore(observeModels, () => installed(model))
  return { model, classic, ready: ready && !classic }
}

type Props = {
  original: Candidate
  target?: Size
  plan?: UpscalePlan
  result?: Enhanced
  enabled: boolean
  comparing: boolean
  disabled: boolean
  preserve: boolean
  start: (model: SuperModel) => void
  select: (enabled: boolean) => void
  compare: () => void
  models: (model: SuperModel) => void
}
type AdvancedProps = Pick<Props, 'preserve' | 'models' | 'start' | 'result' | 'plan' | 'disabled'> & {
  change: (value: boolean) => void
}
export function AdvancedDetail({ preserve, change, models, start, result, plan, disabled }: AdvancedProps) {
  const { model, classic, ready } = useChoice()
  return (
    <>
      <label className="gw-check">
        <input type="checkbox" checked={preserve} onChange={(e) => change(e.target.checked)} />
        {tr('超分保留细纹')}
        <span>
          {classic ? tr('已选经典') : modelTitle(model) + ' ' + detailStrength(model, 0, preserve) + '%'}
        </span>
      </label>
      <p>{tr('开启后降低神经超分强度，减轻织物或皮肤纹理被抹平的情况。仅影响下次超分。')}</p>
      <div className="gw-inline">
        <button onClick={() => models(model)}>{tr('选择超清算法')}</button>
        {result && plan && (
          <ModelButton
            requires={!disabled && !classic ? [model] : undefined}
            disabled={disabled || !ready} className="is-intensive" onClick={() => start(model)}
          >
            {tr('重新超分')}
          </ModelButton>
        )}
      </div>
    </>
  )
}
export default function DetailControls({
  original,
  target,
  plan,
  result,
  enabled,
  comparing,
  disabled,
  start,
  select,
  compare,
  models,
  preserve,
}: Props) {
  const { model, classic, ready } = useChoice()
  const region = original.workflow.mode === 'fill'
  const needed = plan && !result
  const show = target && plan
  const outputShort =
    target && result && (result.image.width < target.width || result.image.height < target.height)
  const stale =
    plan &&
    result &&
    (plan.result.width > result.image.width ||
      plan.result.height > result.image.height ||
      model !== result.model ||
      preserve !== result.preserve)
  return (
    <div className="gw-detail" role="group" aria-label={tr('生成细节')}>
      <p className="gw-sizes">
        <span>
          {tr('千问原生')} <b data-native>{sizeText(original.native)}</b>
        </span>
        {target && (
          <span>
            {region ? tr('取景目标') : original.workflow.mode === 'insert' ? tr('物件目标') : tr('合成目标')}{' '}
            <b data-target>{sizeText(target)}</b>
          </span>
        )}
      </p>
      {original.sampled && (
        <p>
          {original.sampled.reused ? tr('复用原片取景') : original.sampled.original ? tr('原片取景') : tr('编辑预览取景')}{' '}
          {sizeText(original.sampled)}
          {original.sampled.constrained ? tr(' · 内存保护') : ''}
        </p>
      )}
      {original.workflow.mode === 'insert' && <p>{tr('透明物件去除留白后')} {sizeText(original.image)}</p>}
      {show && needed && (
        <>
          <div className="gw-inline">
            <ModelButton
              requires={!disabled && !classic ? [model] : undefined}
              className="is-intensive"
              aria-label={tr('原片细节')}
              title={tr('只增强这次的生成内容，不重新运行千问')}
              disabled={disabled || !ready}
              onClick={() => start(model)}
            >
              <ScanSearch size={14} />
              {tr('原片细节')}
            </ModelButton>
            <button className="gw-detail-model" onClick={() => models(model)} title={tr('算法选择 · 二倍超清')} aria-label={tr('查看超清模型')}>
              <Settings2 size={14} />
              {ready ? modelTitle(model) : tr('选择超清算法')}
            </button>
          </div>
          <p>
            {ready
              ? tr('预计 {0} 轮分块超分至 {1}，细节由模型推测。', plan.steps.length, sizeText(plan.result))
              : classic
                ? tr('已选择经典插值。需要 AI 超分时，请在算法选择中切换。')
                : tr('未安装超清模型。当前按原选区合成，放大使用插值。')}
          </p>
        </>
      )}
      {show && result && (
        <>
          <div className="gw-inline gw-hd-actions">
            <button aria-pressed={!enabled} disabled={disabled} onClick={() => select(false)}>
              {tr('原生成')}
            </button>
            <button aria-pressed={enabled} disabled={disabled} onClick={() => select(true)}>
              {tr('AI 超分')}
            </button>
            <button aria-pressed={comparing} disabled={disabled} onClick={compare}>
              <Columns2 size={13} />
              {comparing ? tr('看合成结果') : tr('细节对比')}
            </button>
          </div>
          <p>
            {modelTitle(result.model)}
            {result.preserve ? tr(' · 保留细纹') : ''} · <b data-enhanced>{sizeText(result.image)}</b> ·{' '}
            {result.seconds} {tr('秒')}
          </p>
          <p>
            {tr(result.backend)} · {tr('{0} 轮分块超分。', result.passes)}
            {comparing && tr('对比显示未合成的取景。')}
            {tr(enabled ? '将使用超分结果合成。' : '将使用原生成合成。')}
          </p>
          {stale && ready && <p>{tr('设置或目标尺寸已变化，可在高级设置里重新超分。')}</p>}
        </>
      )}
      {show && (result ? enabled && outputShort : plan.limited && ready) && (
        <p className="gw-hint">{tr('超分未覆盖全部目标像素，剩余尺寸用插值补齐。')}</p>
      )}
      {target && !plan && <p>{tr('生成尺寸已满足当前用途，无需超分。')}</p>}
    </div>
  )
}
