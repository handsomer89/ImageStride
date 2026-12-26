import { useCallback, useEffect, useRef, useState } from 'react'
import type { Preset } from '../../core/model'

export type PreviewLook = (look: Preset | null, quick?: boolean) => void

// Hover is transient. A strength change remains visible until the user exits
// or applies a look. Neither path writes to the catalog or edit history.
export function useLookPreview(
  preview: PreviewLook,
  displayed: Preset | null | undefined,
  subject: string | HTMLCanvasElement,
) {
  const [held, hold] = useState<Preset | null>(null)
  const temporary = useRef(false)
  const timer = useRef(0)
  const scrubbing = useRef(false)
  const ignoreUntilRelease = useRef(false)

  const reset = useCallback(() => {
    window.clearTimeout(timer.current)
    temporary.current = false
    scrubbing.current = false
    hold(null)
  }, [])
  const clear = useCallback(() => {
    reset()
    preview(null)
  }, [preview, reset])

  // A change of RAW decode variant can replace the canvas for the same photo.
  useEffect(
    () => () => {
      ignoreUntilRelease.current = false
      clear()
    },
    [clear, subject],
  )
  useEffect(() => {
    // Moving directly between tiles can clear A and schedule B in one
    // gesture. An external reset must not cancel B's pending hover timer.
    if (displayed === null) {
      temporary.current = false
      hold(null)
    }
  }, [displayed])

  const active = !!held && displayed !== null
  useEffect(() => {
    if (!active) return
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      // Let menus, editing fields and modal dialogs use their own Escape first.
      if (document.querySelector('dialog[open], .lb-popover')) return
      if (
        event.target instanceof Element &&
        event.target.closest(
          'textarea, select, input:not([type=range]):not([type=checkbox]), [contenteditable=true]',
        )
      )
        return
      event.preventDefault()
      ignoreUntilRelease.current = scrubbing.current
      clear()
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [active, clear])

  function show(look?: Preset, quick = false) {
    if (ignoreUntilRelease.current) {
      if (!quick) ignoreUntilRelease.current = false
      return
    }
    window.clearTimeout(timer.current)
    temporary.current = false
    scrubbing.current = quick
    hold(look ?? null)
    preview(look ?? null, quick)
  }

  function hover(candidate?: () => Preset | undefined, selected = false) {
    window.clearTimeout(timer.current)
    if (temporary.current) {
      temporary.current = false
      preview(held)
    }
    if (!candidate || (selected && held)) return
    timer.current = window.setTimeout(() => {
      const look = candidate()
      if (!look) return
      temporary.current = true
      preview(look)
    }, 145)
  }
  return { active, show, hover, clear }
}
