import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Edit } from '../../core/model'
import {
  changesShape,
  guardSource,
  prepareGuard,
  toggleGuard,
  withGuard,
  type GuardSource,
} from '../../engine/guard/automatic'
import { matteFor } from '../../engine/masks/prepare'
import { isMatteQuality } from '../../engine/masks/cutout'
import { desktop } from '../../platform/desktop'
import { installed, models, preferred } from '../../platform/models'
import type { MaskProps } from '../masks/MaskTools'

type Mask = Awaited<ReturnType<typeof prepareGuard>>
type Outcome = Mask | { error: string }
type Run = { key: symbol; source: GuardSource; task: Promise<Outcome>; result?: Outcome; report?: (label: string) => void }
export type AutoGuard = ReturnType<typeof useAutoGuard>

// This hook is mounted with the studio, not the inspector. Hiding the panel
// doesn't change the intent, and simply opening it never starts inference.
export function useAutoGuard(props: MaskProps | null, say: (message: string) => void) {
  const cutout = preferred('cutout')
  const choice = cutout.active ?? cutout.selected
  const preferredQuality = isMatteQuality(choice.id) ? choice.id : 'matte'
  const precise = installed(preferredQuality === 'semantic' ? 'matte' : preferredQuality)
  const base = props?.base
  const automatic = models().automatic
  const segment = installed('segment')
  const source = base && guardSource(base, preferredQuality, precise, segment)
  const key = useMemo(
    () => Symbol(),
    [
      props?.original,
      props?.gpu,
      automatic,
      segment,
      base?.semantic?.map,
      base?.garment?.map,
      base?.garment?.manual,
      source?.quality,
      source?.map,
      source?.matte,
      base?.guard,
      base?.guardPaused,
    ],
  )
  const active = useRef<{ key: symbol; base?: Edit } | null>(null)
  const pending = useRef<Run | null>(null)
  const warned = useRef<symbol | null>(null)
  const [progress, setProgress] = useState<{ key: symbol; busy?: boolean; error?: string }>()
  useLayoutEffect(() => {
    active.current = { key, base }
    if (pending.current?.key !== key) pending.current = null
    return () => {
      active.current = null
    }
  }, [key, base])

  function start(source: GuardSource, refresh = false): Run {
    if (!refresh && pending.current?.key === key) return pending.current
    const load = async (): Promise<Outcome> => {
      try {
        if (!props || !base) return { error: '没有可用的原图' }
        return await prepareGuard(source, { edit: base, automatic, segment }, (quality, map) => {
          if (quality !== source.quality) {
            // The original task may have been cancelled or superseded while
            // the model was running. Check before starting another worker.
            if (active.current?.key !== key || pending.current !== run)
              throw Error('照片已经变化，请重新调整')
            run.report?.('液化背景修复 · 改用智能选区')
          }
          return matteFor(props.original, props.gpu, quality, map)
        })
      } catch (error) {
        return { error: error instanceof Error ? error.message : '人物分离失败' }
      }
    }
    const run: Run = { key, source, task: load() }
    pending.current = run
    setProgress({ key, busy: true })
    void run.task.then((result) => {
      run.result = result
      if (pending.current === run && active.current?.key === key)
        setProgress({ key, error: 'error' in result ? result.error : undefined })
    })
    return run
  }

  function warnOnce() {
    if (warned.current === key) return
    warned.current = key
    say(
      source
        ? '未分离出人物，已保留形变。可在液化背景修复中重试'
        : '背景尚未保护，请在液化背景修复中安装模型',
    )
  }

  function protectedEdit(next: Edit, run: Run, result: Mask, committed: boolean, explicit = false) {
    if (committed && result.quality !== run.source.quality)
      say('首选抠图失败，已用智能选区保护背景。可点「重新分离人物」重试首选算法')
    return withGuard(next, result.quality, result.matte, !explicit)
  }

  function finish(next: Edit, title: string, run: Run, explicit: boolean) {
    if (!props || !source) return
    // Reuse the same pending segmentation across a whole stroke. Its mask
    // and geometry are written together. Cancel leaves both entirely untouched.
    void props.generate(title, async (report) => {
      run.report = report
      report('液化背景修复 · 分离人物与背景')
      const result = await run.task
      report('液化背景修复 · 应用形变')
      if (active.current?.key !== key || active.current.base !== base || pending.current !== run)
        throw Error('照片已经变化，请重新调整')
      if ('error' in result) {
        if (explicit) throw Error(result.error)
        warnOnce()
        return next
      }
      return protectedEdit(next, run, result, true, explicit)
    })
  }

  function apply(next: Edit, title?: string) {
    if (!props || !base) return
    if (base.guard?.automatic && next.guard === base.guard && !changesShape(next)) {
      const { guard: _mask, ...clean } = next
      return props.onChange(clean, title)
    }
    if (!desktop || base.guard || base.guardPaused || !changesShape(next, base))
      return props.onChange(next, title)
    if (!source) {
      if (title) warnOnce()
      return props.onChange(next, title)
    }
    const run = start(source)
    if (run.result && 'matte' in run.result)
      return props.onChange(protectedEdit(next, run, run.result, !!title), title)
    if (!run.result && title) return finish(next, title, run, false)
    if (title) warnOnce()
    props.onChange(next, title)
  }

  function create() {
    if (!props || !base) return
    // A damaged or completely erased backdrop mask cannot be repaired by
    // reading the same mask again. Retry against the actual source pixels.
    const fresh =
      source?.matte && (base.guard || status?.error)
        ? guardSource(
            { ...base, background: undefined, lighting: undefined, lens: undefined },
            preferredQuality,
            precise,
            segment,
          )
        : undefined
    const request = fresh ?? (source?.matte && status?.error ? undefined : source)
    if (!request) return props.open(choice.requires)
    warned.current = null
    finish(base, '液化背景修复', start(request, true), true)
  }

  function toggle(enabled: boolean) {
    if (!props || !base) return
    if (enabled && !base.guard && source && changesShape(base)) return create()
    props.onChange(toggleGuard(base, enabled), enabled ? '启用背景保护' : '暂停背景保护')
  }

  const status = key === progress?.key ? progress : undefined
  return { apply, toggle, create, available: !!source, pending: !!status?.busy, error: status?.error }
}
