import { tr } from '../i18n/index.ts'
import { useLayoutEffect, useRef, useState } from 'react'
import type { Photo, Edit } from '../core/model'
import { sameEdit } from '../core/equality'
import { recipeSummary } from '../features/presets/feedback'
import { presetTitle } from '../features/presets/display'
import { kindOf, type Kind } from '../core/presets/library'
import { prepareEffects, withPreset } from '../features/editor/recipe'
import type { LookApplication } from '../features/presets/choiceGroups'
import type { usePhoto } from './usePhoto'
import type { useStudio } from './useStudio'

type Selection = { key?: string; strength: number; base: WeakRef<Edit>; kind?: Kind }
type Pending = { name: string; label: string }
type Options = Pick<ReturnType<typeof usePhoto>, 'previewSource' | 'prepareFrame'> & {
  studio: ReturnType<typeof useStudio>
  gpu: boolean
  editing: boolean
  clearOverlay: () => void
}

// Let the pending indicator paint before synchronous colour or WebGL work.
// An explicit click is the only thing which starts this pipeline.
function paint() {
  return new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))
}

export function useLookApplication({
  studio,
  gpu,
  editing,
  previewSource,
  prepareFrame,
  clearOverlay,
}: Options) {
  const { current, selected, project, commit, say } = studio
  const [pending, setPending] = useState<Pending>()
  const active = useRef<AbortController | null>(null)
  // History already owns the immutable edits. Don't keep masks and face data
  // alive after their project or undo history is released.
  const [choices] = useState(() => new WeakMap<Edit, Selection>())
  const choice = current && choices.get(current.edit)
  const selection = selected.join('|')

  function cancel() {
    active.current?.abort()
    active.current = null
    setPending(undefined)
  }
  useLayoutEffect(() => {
    setPending(undefined)
    return () => {
      active.current?.abort()
      active.current = null
    }
  }, [project.id, current?.id, current?.edit, selection, editing, gpu])

  async function run(
    items: Photo[],
    protect: boolean,
    preset?: LookApplication,
    key?: string,
    strength = 100,
  ) {
    if (!editing || !current || !items.length) return
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    const name = preset ? presetTitle(preset) : tr('无效果')
    const title = !preset ? '移除预设' : (protect ? '批量应用' : '应用') + '「' + preset.name + '」'
    const report = (label: string) => {
      signal.throwIfAborted()
      setPending({ name, label })
    }
    report('准备照片')
    try {
      await paint()
      const changes = new Map<string, Edit>()
      const notices: Set<string>[] = []
      const kind = key && preset ? kindOf(preset) : undefined
      for (const [i, photo] of items.entries()) {
        signal.throwIfAborted()
        const previous = choices.get(photo.edit)
        const base = previous?.base.deref()
        if (!preset && !base) continue
        // Alternative strengths and full recipes start from the same base.
        // Portrait and colour components still layer on one another.
        const replace = !!key && (previous?.key === key || (kind === 'full' && previous?.kind === 'full'))
        const before = base && replace ? base : photo.edit
        const status = (text: string) =>
          report(items.length === 1 ? text : tr(text) + ' · ' + (i + 1) + ' / ' + items.length)
        let next: Edit
        if (preset) {
          status('准备参数')
          const result = await prepareEffects(
            photo,
            withPreset(before, preset, protect),
            preset,
            protect,
            gpu,
            status,
            null,
            photo.id === current.id ? previewSource : undefined,
            signal,
          )
          signal.throwIfAborted()
          notices.push(result.issues)
          next = result.edit
        } else {
          next = base!
        }
        if (sameEdit(photo.edit, next)) continue
        if (preset) choices.set(next, { key, strength, kind, base: new WeakRef(before) })
        changes.set(photo.id, next)
      }
      const target = changes.get(current.id)
      const present = target ? await prepareFrame(target, signal, report) : undefined
      signal.throwIfAborted()
      // A click or change of photo queued during rendering must win even
      // when the last processing step ran synchronously on the renderer.
      await paint()
      signal.throwIfAborted()
      const n = commit(title, (photo) => {
        const edit = changes.get(photo.id)
        return edit ? { ...photo, edit } : photo
      })
      if (n && present) {
        clearOverlay()
        present()
      }
      say(!preset && n ? '已恢复预设前的调整' : recipeSummary(n, notices))
    } catch (error) {
      if (!signal.aborted)
        say(tr('预设应用失败') + (error instanceof Error && error.message ? ' · ' + tr(error.message) : ''))
    } finally {
      if (active.current === controller) {
        active.current = null
        setPending(undefined)
      }
    }
  }
  return {
    pending,
    cancel,
    run,
    activeKey: choice?.key,
    activeStrength: choice?.strength,
    clearSelection(items: Photo[]) {
      return items.some((photo) => choices.get(photo.edit)?.base.deref())
        ? () => void run(items, true)
        : undefined
    },
    onClearLook: choice?.base.deref() ? () => void run([current], false) : undefined,
  }
}
