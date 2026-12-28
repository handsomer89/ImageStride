import { locale, tr } from '../../i18n/index.ts'

// Engine names are stable across languages and can combine several labels,
// e.g. left/right controls or a selection made of multiple body regions.
// Only use these helpers for built-in terms, never filenames or user text.
export function toolLabel(name: string) {
  const translated = tr(name)
  if (translated !== name || locale() === 'zh-CN') return translated
  const texture = /^匀肤 · 肌理 (\d+)$/.exec(name)
  if (texture) return tr('匀肤 · 肌理 {0}', texture[1])
  return name
    .split(' · ')
    .map((term) => term.split(' + ').map((part) => tr(part)).join(' + '))
    .join(' · ')
}

// Layer names inside errors can themselves contain dots, braces and UI terms.
// Keep them opaque when switching languages during a manual inspection.
export function inspectionLabel(message: string) {
  if (locale() === 'zh-CN') return message
  const error = /^(原片检查失败|无法读取原图) · ([\s\S]+)$/.exec(message)
  if (!error) return toolLabel(message)
  const layer = /^无法读取高清图层「([\s\S]*)」，请恢复该图层或隐藏后重试。$/.exec(error[2])
  const reason = layer ? tr('无法读取高清图层「{0}」，请恢复该图层或隐藏后重试。', layer[1]) : tr(error[2])
  return tr(error[1] + ' · {0}', reason)
}

export function toolList(labels: readonly string[]) {
  return labels.map(toolLabel).join(locale() === 'en-US' ? ', ' : '、')
}

function controlTitle(name: string) {
  const level = /^(RGB|红|绿|蓝) (.+)$/.exec(name)
  if (level) return tr(level[1]) + ' ' + tr(level[2])
  const grading = /^(阴影|中间调|高光|全局)分级(.+)$/.exec(name)
  if (grading) return tr('{0}分级{1}', tr(grading[1]), tr(grading[2]))
  const selective = /^可选颜色 (\S+) (\S+)$/.exec(name)
  if (selective) return tr('可选颜色 {0} {1}', tr(selective[1]), tr(selective[2]))
  const suffix = /^(.+)(色轮|色阶|范围|色相|饱和度)$/.exec(name)
  if (suffix && (suffix[1] === 'RGB' || tr(suffix[1]) !== suffix[1]))
    return tr('{0}' + suffix[2], tr(suffix[1]))
  return toolLabel(name)
}

const countedActions: readonly [RegExp, string][] = [
  [/^创建 (\d+) 张虚拟副本$/, '创建 {0} 张虚拟副本'],
  [/^粘贴效果到 (\d+) 张$/, '粘贴效果到 {0} 张'],
  [/^批量同步 (\d+) 张$/, '批量同步 {0} 张'],
  [/^重置人物 (\d+)$/, '重置人物 {0}'],
]

// History keeps source titles so a language switch never rewrites edits.
// Handle the two free-form preset titles first, before splitting tool names.
export function toolHistory(title: string): string {
  if (locale() === 'zh-CN') return title
  const preset = /^(批量)?应用「([\s\S]*)」$/.exec(title)
  if (preset) return tr(preset[1] ? '批量应用「{0}」' : '应用「{0}」', preset[2])
  const exact = tr(title)
  if (exact !== title) return exact
  for (const [pattern, key] of countedActions) {
    const count = pattern.exec(title)
    if (count) return tr(key, count[1])
  }
  const mark = /^(设置色标|收藏照片|取消收藏) · (\d+) 张$/.exec(title)
  if (mark) return tr(mark[1]) + ' · ' + tr('{0} 张', mark[2])
  const pair = /^(联动|解锁)(.+)左右调整$/.exec(title)
  if (pair) return tr(pair[1] + '{0}左右调整', toolLabel(pair[2]))
  const action = /^(重置|调整|选择|从空白涂抹|后调色)(.+)$/.exec(title)
  if (action) return tr(action[1] + '{0}', controlTitle(action[2]))
  return controlTitle(title)
}
