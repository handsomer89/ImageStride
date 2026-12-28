import { labelList, presetTitle } from './display'
import { locale, tr } from '../../i18n/index'
import { useEffect, useState } from 'react'
import { Heart, ListChecks, Settings2, Trash2 } from 'lucide-react'
import { kindLabels, type Item } from '../../core/presets/library'
import { presetIncludes } from '../../core/presets/capture'
import { PreviewHint } from './PreviewPair'
import './lookRows.css'

type Props = {
  group: string
  entries: Item[]
  collapsed: boolean
  toggle: () => void
  pack: () => void
  settings?: () => void
  moveHere?: () => void
  selected?: string
  applied?: string
  picks: string[]
  favorites: string[]
  favorite: (item: Item) => void
  choose: (item: Item) => void
  details: (item: Item) => void
  manage: (item: Item) => void
  remove: (item: Item) => void
  combining: boolean
  count: number
}

// Keep repeated labels out of long runs of similar recipes. The detail sheet
// lists every effect and missing dependency regardless of the short row tag.
function tag(item: Item, previous?: Item) {
  const p = item.preset
  if (p.develop?.neural || (p.detail && p.detail.model !== 'bicubic')) return 'AI'
  if (item.kind !== 'color' && previous?.kind !== item.kind) return '人像'
  if (item.kind === 'portrait' && p.complexion?.strength) return 'AI'
}

type Target = { id: string; anchor: HTMLElement; keyboard?: boolean }

function usePreviewHint() {
  const [target, point] = useState<Target>()
  const [shown, show] = useState<Target>()
  function dismiss() {
    point(undefined)
    show(undefined)
  }
  useEffect(() => {
    const owner = target?.anchor.ownerDocument.defaultView
    if (!owner || !target) return
    const timer = owner.setTimeout(() => {
      const { anchor } = target
      if (anchor.isConnected && anchor.offsetWidth && anchor.matches(':hover, :focus-visible')) show(target)
      // Keyboard focus may scroll the newly focused row into view first.
      if (target.keyboard) owner.addEventListener('scroll', dismiss, true)
    }, target.keyboard ? 60 : 260)
    const events = ['resize', 'blur', 'pointerdown', 'keydown'] as const
    if (target.keyboard) owner.addEventListener('pointermove', dismiss, true)
    else owner.addEventListener('scroll', dismiss, true)
    for (const event of events) owner.addEventListener(event, dismiss, true)
    return () => {
      owner.clearTimeout(timer)
      owner.removeEventListener('scroll', dismiss, true)
      owner.removeEventListener('pointermove', dismiss, true)
      for (const event of events) owner.removeEventListener(event, dismiss, true)
    }
  }, [target])
  return { point, dismiss, hint: target === shown ? shown : undefined }
}

export default function LookRows({
  group,
  entries,
  collapsed,
  toggle,
  pack,
  settings,
  moveHere,
  selected,
  applied,
  picks,
  favorites,
  favorite,
  choose,
  details,
  manage,
  remove,
  combining,
  count,
}: Props) {
  const { point, dismiss, hint } = usePreviewHint()
  const action = combining
    ? '加入组合'
    : count > 1
      ? tr('应用到已选 {0} 张，保留各张手调', count)
      : count
        ? '应用到当前照片'
        : '没有可见照片'
  return (
    <section className="lb-group" aria-label={group}>
      <div className="lb-heading">
        <button
          aria-label={group}
          aria-expanded={!collapsed}
          onClick={toggle}
          title={entries.length ? tr('展开或收起，右键批量分享') : undefined}
          onContextMenu={(e) => {
            e.preventDefault()
            if (entries.length) pack()
          }}
        >
          <i aria-hidden="true" />
          <span>{group}</span>
          <small>{entries.length}</small>
        </button>
        {settings && (
          <button aria-label={tr('管理分类「{0}」', group)} title={tr('重命名或删除分类')} onClick={settings}>
            <Settings2 size={14} />
          </button>
        )}
      </div>
      {!collapsed &&
        (entries.length ? (
          <div className="lb-rows">
            {entries.map((item, index) => {
              const { id, preset: p, kind } = item
              const title = presetTitle(p)
              const current = selected === id
              const active = combining ? picks.includes(id) : applied === id
              const star = favorites.includes(id)
              const badge = tag(item, entries[index - 1])
              return (
                <div
                  className={'lb-cell' + (current ? ' is-current' : '') + (active ? ' is-applied' : '')}
                  key={id}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    manage(item)
                  }}
                >
                  <button
                    type="button"
                    className="lb-name"
                    disabled={!combining && !count}
                    aria-pressed={active}
                    aria-label={title}
                    aria-description={[tr(kindLabels[kind]), labelList(presetIncludes(p)), tr(action), tr('右键管理')].join(
                      locale() === 'zh-CN' ? '。' : '. ',
                    )}
                    onPointerEnter={(event) => {
                      if (event.pointerType === 'mouse' && !event.buttons)
                        point({ id, anchor: event.currentTarget })
                    }}
                    onPointerLeave={dismiss}
                    onFocus={(event) => {
                      if (event.currentTarget.matches(':focus-visible'))
                        point({ id, anchor: event.currentTarget, keyboard: true })
                    }}
                    onBlur={dismiss}
                    onClick={(e) => {
                      // Native keyboard activation has detail 0. Ignore the
                      // second click so a habitual double click runs once.
                      if (e.detail <= 1) choose(item)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'F2') {
                        e.preventDefault()
                        e.stopPropagation()
                        manage(item)
                      } else if (e.key === 'Enter') {
                        e.preventDefault()
                        e.stopPropagation()
                        if (!e.repeat && !e.nativeEvent.isComposing) choose(item)
                      }
                    }}
                  >
                    <span>{title}</span>
                    {badge && <small className="lb-kind">{tr(badge)}</small>}
                  </button>
                  {hint?.id === id && <PreviewHint anchor={hint.anchor} item={item} action={action} />}
                  {!combining && (
                    <button
                      type="button"
                      className="lb-info"
                      aria-label={tr('查看「{0}」明细', title)}
                      title={tr('查看明细或只选部分效果')}
                      onClick={() => details(item)}
                    >
                      <ListChecks size={15} />
                    </button>
                  )}
                  <button
                    type="button"
                    className={'lb-heart' + (star ? ' is-marked' : '')}
                    onClick={() => favorite(item)}
                    aria-label={tr('收藏「{0}」', title)}
                    title={star ? tr('取消收藏') : tr('添加到收藏')}
                    aria-pressed={star}
                  >
                    <Heart size={14} fill={star ? 'currentColor' : 'none'} />
                  </button>
                  {item.index !== undefined && (
                    <button
                      type="button"
                      className="lb-remove-preset"
                      aria-label={tr('删除预设「{0}」', title)}
                      aria-haspopup="dialog"
                      title={tr('删除预设')}
                      onKeyDown={(e) => {
                        // The editor normally uses Space to show the original.
                        if (e.key === ' ' || e.key === 'Enter') e.stopPropagation()
                      }}
                      onClick={() => remove(item)}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        ) : (
          <p>
            {moveHere ? (
              <button className="lb-move-here" aria-label={tr('移入预设到「{0}」', group)} onClick={moveHere}>
                {tr('＋ 移入预设')}
              </button>
            ) : (
              tr('选择这个分类后，可直接导入 XMP 或 ISLOOK。')
            )}
          </p>
        ))}
    </section>
  )
}
