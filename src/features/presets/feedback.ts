import { locale, tr } from '../../i18n/index.ts'
import { recipeNotices, recipeSummary as chineseSummary } from '../../core/presets/feedback.ts'

// Only the known notices from prepareEffects reach this formatter. They are
// stored in Chinese so regrouping and retrying never depend on the UI language.
export function recipeIssue(issue: string) {
  if (locale() === 'zh-CN') return issue
  const missing = /^(.+)定位不足，已跳过$/.exec(issue)
  if (missing) return tr('{0}定位不足，已跳过', tr(missing[1]))
  const partial = /^部分人物(.+)定位不足，仅调整可用部位$/.exec(issue)
  if (partial) return tr('部分人物{0}定位不足，仅调整可用部位', tr(partial[1]))
  const full = /^智能选区已满 (\d+) 层，未叠加新层$/.exec(issue)
  if (full) return tr('智能选区已满 {0} 层，未叠加新层', full[1])
  const skipped = /^智能选区最多 (\d+) 层，已跳过末尾 (\d+) 层$/.exec(issue)
  if (skipped) return tr('智能选区最多 {0} 层，已跳过末尾 {1} 层', skipped[1], skipped[2])
  const fallback = /^(背景|液化保护)改用(.+)$/.exec(issue)
  if (fallback) return tr(fallback[1] === '背景' ? '背景改用{0}' : '液化保护改用{0}', tr(fallback[2]))
  return tr(issue)
}

export function recipeWarnings(issues: readonly string[]) {
  return issues.map(recipeIssue).join(locale() === 'zh-CN' ? '、' : ' · ')
}

export function recipeSummary(updated: number, byPhoto: readonly ReadonlySet<string>[]) {
  if (locale() === 'zh-CN') return chineseSummary(updated, byPhoto)
  const { affected, top, total } = recipeNotices(byPhoto)
  const result = updated ? tr('已应用到 {0} 张照片，可逐张撤销', updated) : tr('没有需要更新的参数')
  if (!affected) return result
  const details = top
    .map(([issue, n]) => recipeIssue(issue) + (n === affected ? '' : tr('（{0} 张）', n)))
    .join(' · ')
  const extra = total > top.length ? tr(' 等 {0} 项提示', total) : ''
  if (byPhoto.length === 1) return details + extra + ' · ' + (updated ? tr('其余可用调整已应用') : result)
  return tr('{0} · {1} 张有提示 · {2}', result, affected, details + extra)
}
