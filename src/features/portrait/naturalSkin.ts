import { FacePatchUnavailable } from '../../engine/portrait/subjects.ts'
import { locale, tr } from '../../i18n/index.ts'
import { toolList } from '../editor/toolLabels.ts'

type Step = 'AI 祛瑕' | 'AI 匀肤'

// IPC errors may contain local paths. Only known failures become UI text.
function reason(error: unknown) {
  if (error instanceof FacePatchUnavailable) return '人脸太小或不够清晰'
  if (!(error instanceof Error)) return ''
  const message = error.message.replace(/^Error invoking remote method 'studio:inference': (?:Error: )?/, '')
  if (error.name === 'AbortError' || message === '已取消') throw Error('已取消')
  switch (message) {
    case '推理超时':
    case '推理进程意外退出':
    case '可用内存不足':
      return message
    case '请稍后重试，当前有多项任务': return '本机任务繁忙'
    case '本地推理正在恢复，请稍后重试': return '本地推理正在恢复'
    case '本地模型运行失败，请检查可用内存或在模型中心重新安装': return '本地模型运行失败'
    case '模型校验失败，请在模型中心修复': return '模型校验失败'
    default: return ''
  }
}

export function skinFailure(step: Step, error: unknown) {
  return { step, reason: reason(error) }
}
export type SkinFailure = ReturnType<typeof skinFailure>

export function skinNotice(failures: SkinFailure[]) {
  if (!failures.length) return ''
  const reasons = new Set(failures.map(f => f.reason))
  const explain = (name: string, why: string) => why ? tr('{0}（{1}）', name, tr(why)) : name
  const names = reasons.size === 1
    ? explain(toolList(failures.map(f => f.step)), failures[0].reason)
    : failures.map(f => explain(tr(f.step), f.reason)).join(locale() === 'en-US' ? ', ' : '、')
  const advice = reasons.has('人脸太小或不够清晰')
    ? tr('请换用更清晰的近照或手动点修。')
    : reasons.has('模型校验失败')
      ? tr('请在模型中心修复模型，再点「自然美肤」。')
      : reasons.has('可用内存不足')
        ? tr('请释放内存，再点「自然美肤」。')
        : tr('稍后再点「自然美肤」重试。')
  return tr('已应用磨皮和基础肤色调整。{0} 未更新，保留原设置。{1}', names, advice)
}
