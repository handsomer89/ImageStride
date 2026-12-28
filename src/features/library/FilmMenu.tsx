import { tr } from '../../i18n/index'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, Heart, Info } from 'lucide-react'
import type { Photo } from '../../core/model'
import { badgeLabels, kept, type Badge, type BadgeOptions, type Mark } from './selection'

export type FilmPopup =
  | { kind: 'photo'; id: string; x: number; y: number }
  | { kind: 'options'; rect: DOMRect }

export function FilmMenu({
  anchor,
  name,
  close,
  children,
}: {
  anchor: FilmPopup
  name: string
  close: () => void
  children: ReactNode
}) {
  const menu = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = menu.current!
    const { width, height } = node.getBoundingClientRect()
    const x = anchor.kind === 'photo' ? anchor.x : anchor.rect.right - width
    const y =
      anchor.kind === 'photo'
        ? anchor.y
        : anchor.rect.bottom + height + 10 < innerHeight
          ? anchor.rect.bottom + 5
          : anchor.rect.top - height - 5
    node.style.left = Math.max(6, Math.min(x, innerWidth - width - 6)) + 'px'
    node.style.top = Math.max(6, Math.min(y, innerHeight - height - 6)) + 'px'
    node.focus({ preventScroll: true })
  }, [anchor])
  return createPortal(
    <div
      ref={menu}
      className="fs-menu"
      role="menu"
      tabIndex={-1}
      aria-label={name}
      onClick={(e) => {
        if (anchor.kind === 'photo' || (e.target as Element).closest('[role="menuitem"]')) close()
      }}
      onKeyDown={(e) => {
        if ([' ', 'Enter', 'Tab', 'ArrowLeft', 'ArrowRight'].includes(e.key)) e.stopPropagation()
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
        e.stopPropagation()
        e.preventDefault()
        const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
        if (!buttons.length) return
        const at = buttons.findIndex((b) => b === document.activeElement)
        const n =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? buttons.length - 1
              : e.key === 'ArrowDown'
                ? at + 1
                : (at <= 0 ? buttons.length : at) - 1
        buttons[n % buttons.length]?.focus()
      }}
    >
      {children}
    </div>,
    document.body,
  )
}

export function InfoAction({ open, disabled }: { open: () => void; disabled?: boolean }) {
  return (
    <button type="button" role="menuitem" aria-keyshortcuts="I" onClick={open} disabled={disabled}>
      <Info size={15} />
      {tr('照片信息')}<kbd aria-hidden="true">I</kbd>
    </button>
  )
}

export function FavoriteAction({
  targets,
  change,
}: {
  targets: Photo[]
  change: (patch: Mark, shift: boolean) => void
}) {
  const keep = !!targets.length && targets.every(kept)
  return (
    <button
      type="button"
      role="menuitem"
      aria-keyshortcuts="P"
      disabled={!targets.length}
      onClick={(e) => change({ favorite: !keep }, e.shiftKey)}
    >
      <Heart size={15} fill={keep ? 'currentColor' : 'none'} />
      {keep ? tr('取消收藏') : tr('收藏')}
      <kbd aria-hidden="true">P</kbd>
    </button>
  )
}

export function BadgeChoices({ options, toggle }: { options: BadgeOptions; toggle: (key: Badge) => void }) {
  return (
    <>
      <p>{tr('缩略图显示')}</p>
      {(Object.keys(badgeLabels) as Badge[]).map((key) => (
        <button
          key={key}
          type="button"
          role="menuitemcheckbox"
          aria-checked={options[key]}
          onClick={() => toggle(key)}
        >
          <Check size={15} aria-hidden="true" />
          {tr(badgeLabels[key])}
        </button>
      ))}
    </>
  )
}
