import { tr } from '../../i18n/index'
import {
  Check,
  Image,
  Paintbrush,
  MessageSquareText,
  Boxes,
  Layers,
  LoaderCircle,
  ArrowRight,
} from 'lucide-react'
import {
  stepsFor,
  regions,
  regionActions,
  regionTaskOf,
  type Step,
  type Workflow,
} from '../../engine/generation/workflow'
import type { RunEvent } from '../../platform/generation'

const stages = {
  source: ['输入', Image],
  region: ['区域', Paintbrush],
  prompt: ['指令', MessageSquareText],
  model: ['扩散采样', Boxes],
  mix: ['融合输出', Layers],
} as const
const progressText = {
  source: '按原片尺寸准备取景',
  detail: '分块增强生成细节',
  checking: '校验本机模型',
  runtime: '启动本地引擎',
  autoencoder: '加载图像编解码器',
  encoder: '准备指令编码器',
  conditioning: '编码指令与参考图',
  diffusion: '准备扩散模型',
  sampling: '生成画面',
  decoding: '还原图像',
}
const sequence: RunEvent['stage'][] = [
  'checking',
  'runtime',
  'autoencoder',
  'encoder',
  'conditioning',
  'diffusion',
  'sampling',
  'decoding',
]
export function JobStatus({
  event,
  seconds,
  cancelled,
}: {
  event: RunEvent
  seconds: number
  cancelled: boolean
}) {
  const active = sequence.indexOf(event.stage)
  const counted = event.stage === 'sampling' || event.stage === 'detail' || event.stage === 'source'
  const step = counted ? (event.step ?? 0) : 0
  const percent =
    event.stage === 'detail'
      ? Math.round((100 * step) / Math.max(1, event.steps ?? 1))
      : event.stage === 'source'
        ? 4
        : event.stage === 'sampling'
          ? 54 + (36 * step) / (event.steps ?? 8)
          : event.stage === 'decoding'
            ? 93
            : 5 + 8 * active
  return (
    <div className="gw-job" role="status" aria-live="polite">
      <div>
        <LoaderCircle className="mc-spin" size={14} />
        {cancelled ? tr('正在停止') : tr(progressText[event.stage])}
        {event.stage === 'sampling' ? ' · ' + step + ' / ' + event.steps : ''}
        <small>{seconds} {tr('秒')}</small>
      </div>
      <div className="gw-track">
        <i style={{ width: percent + '%' }} />
      </div>
      <small>
        {tr(event.device) || tr('本机计算')} ·{' '}
        {event.stage === 'detail'
          ? tr('只处理生成内容，可随时取消')
          : event.stage === 'source'
            ? tr('原片保持只读')
            : active < 6
              ? tr('首次加载或分段编码可能较慢')
              : tr('可在设置中管理模型缓存')}
      </small>
    </div>
  )
}
export default function WorkflowPath({
  value,
  active,
  change,
  event,
  hasResult,
  hasRef,
}: {
  value: Workflow
  active: Step
  change: (name: Step) => void
  event?: RunEvent
  hasResult: boolean
  hasRef: boolean
}) {
  const flow = stepsFor(value)
  const status = event
    ? event.stage === 'source'
      ? 'source'
      : event.stage === 'decoding' || event.stage === 'detail'
        ? 'mix'
        : event.stage === 'encoder' || event.stage === 'conditioning'
          ? 'prompt'
          : 'model'
    : undefined
  const detail: Record<Step, string> = {
    source:
      value.mode === 'background' || value.mode === 'insert'
        ? hasRef
          ? '仅用参考图'
          : '按描述生成'
        : hasRef
          ? '照片 + 参考图'
          : '当前照片',
    region:
      value.mode === 'fill'
        ? regionActions[regionTaskOf(value)]
        : value.mode === 'extend'
          ? tr('外沿 {0}%', value.extend)
          : value.mode === 'insert'
            ? '物件位置'
            : regions[value.region],
    prompt: value.prompt.trim() ? '中文 / English' : '待填写',
    model:
      value.variant === 'standard'
        ? tr('INT8 · {0} 步', value.steps)
        : value.variant === 'turbo4'
          ? 'INT4 · 8 步'
          : 'INT8 · 8 步',
    mix: hasResult
      ? '结果已就绪'
      : value.mode === 'draw'
        ? '新照片'
        : value.mode === 'background'
          ? '本地合成背景'
          : '保留原片',
  }
  return (
    <nav aria-label={tr('工作流节点')} className="gw-path">
      {flow.map((node, i) => {
        const [title, Icon] = stages[node]
        return (
          <div key={node}>
            {i > 0 && <ArrowRight size={14} />}
            <button
              title={tr(title)}
              aria-label={tr('节点 · {0}', tr(title))}
              aria-current={active === node ? 'step' : undefined}
              disabled={!!event}
              data-running={status === node}
              onClick={() => change(node)}
            >
              {status === node ? (
                <LoaderCircle className="mc-spin" size={16} />
              ) : hasResult && node === 'mix' ? (
                <Check size={16} />
              ) : (
                <Icon size={16} />
              )}
              <span>
                <strong>{tr(title)}</strong>
                <small>{tr(detail[node])}</small>
              </span>
            </button>
          </div>
        )
      })}
    </nav>
  )
}
