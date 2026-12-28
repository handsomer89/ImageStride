import { tr } from '../../i18n/index'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Eye, EyeOff } from 'lucide-react'
import {
  defaultFinish,
  groupActive,
  type FinishGroup,
  type FinishSettings,
} from '../../engine/finishing/settings.ts'

type Preview = (value: FinishSettings | null) => void
type Press = {
  group: FinishGroup
  key: number | string
  base: FinishSettings
  sample: FinishSettings
  restore: Preview
}

// Keep the numeric controls on the real edit even if the host renders its
// transient state as a draft. No slider, history entry or preset is written.
export function useGroupPreview(value: FinishSettings, preview?: Preview) {
  const inFlight = useRef<Press | null>(null)
  const [held, show] = useState<Press | null>(null)
  const current = held?.base ?? value
  const release = useCallback((key?: number | string) => {
    const press = inFlight.current
    if (!press || (key !== undefined && key !== press.key)) return
    inFlight.current = null
    show(null)
    press.restore(null)
  }, [])

  useLayoutEffect(() => {
    const cancel = () => release()
    const hidden = () => {
      if (document.hidden) cancel()
    }
    // Do not let a key command operate on a transient preview.
    const keyboard = (e: KeyboardEvent) => {
      const press = inFlight.current
      if (!press || press.key === e.key) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
      }
      cancel()
    }
    window.addEventListener('blur', cancel)
    window.addEventListener('keydown', keyboard, true)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      window.removeEventListener('blur', cancel)
      window.removeEventListener('keydown', keyboard, true)
      document.removeEventListener('visibilitychange', hidden)
      const press = inFlight.current
      inFlight.current = null
      press?.restore(null)
    }
  }, [release])
  useLayoutEffect(() => {
    if (held && (!preview || (value !== held.base && value !== held.sample))) release()
  }, [value, held, preview, release])

  function control(group: FinishGroup, label: string) {
    if (!preview || !groupActive[group](current)) return null
    const active = group === held?.group
    const disabled = !current.enabled || !current.strength
    function begin(key: number | string) {
      if (disabled || inFlight.current || !preview) return
      const sample = { ...current, [group]: defaultFinish()[group] }
      const press = { group, key, sample, base: current, restore: preview }
      inFlight.current = press
      show(press)
      preview(sample)
    }
    return (
      <button
        type="button"
        className="fin-compare"
        disabled={disabled}
        title={tr('按住查看「{0}」调整前，松开恢复。也可聚焦后按住空格或回车。', tr(label))}
        aria-label={tr('按住查看{0}调整前', tr(label))}
        aria-pressed={active}
        onPointerDown={(e) => {
          if (disabled || e.button !== 0 || !e.isPrimary || inFlight.current) return
          e.currentTarget.setPointerCapture(e.pointerId)
          begin(e.pointerId)
        }}
        onPointerUp={(e) => release(e.pointerId)}
        onLostPointerCapture={(e) => release(e.pointerId)}
        onPointerCancel={(e) => release(e.pointerId)}
        onKeyDown={(e) => {
          if (e.key !== ' ' && e.key !== 'Enter') return
          e.preventDefault()
          e.stopPropagation()
          if (!e.repeat) begin(e.key)
        }}
        onKeyUp={(e) => {
          if (e.key !== ' ' && e.key !== 'Enter') return
          e.preventDefault()
          e.stopPropagation()
          release(e.key)
        }}
        onBlur={() => {
          if (active) release()
        }}
      >
        {active ? <EyeOff size={13} /> : <Eye size={13} />}
        {active ? tr('松开恢复') : tr('调整前')}
      </button>
    )
  }
  return { current, control }
}
