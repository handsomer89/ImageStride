import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Edit, Photo } from '../core/model'
import { decodeVariant } from '../engine/develop/settings'
import { noiseMode, reportBlocked, reportPrecision } from '../engine/precision/diagnostics'
import { sourceKey } from '../engine/precision/input'
import { usesByteAssets, observePrecision, precisionEnabled, precisionFallbackReason, precisionRoute } from '../engine/precision/policy'
import { PrecisionWorkspace, WorkspaceHistory, type Preview } from '../engine/precision/workspace'
import { observePreviewPressure } from '../engine/previewMemory'
import { desktop } from '../platform/desktop'
import { tr } from '../i18n/index'

export function usePrecisionPhoto(
  current: Photo | undefined, edit: Edit, draft: boolean, hardware: boolean,
  reload: number, visible: boolean, comparison: boolean, missingModel: boolean, project?: string,
) {
  const enabled = useSyncExternalStore(observePrecision, precisionEnabled)
  const [recent] = useState(() => new WorkspaceHistory())
  const photo = current && { ...current, edit }
  const route = photo && precisionRoute(photo)
  const source = visible && photo && route === 'auto' ? sourceKey(photo) : ''
  const key = source && JSON.stringify([source, reload, project])
  const [failed, setFailed] = useState<{ key: string; reason: string }>()
  // Removing a failed neural pass must let classic processing recover.
  // Source and memory failures still require a new source or explicit reload.
  const failure = failed?.key === key && (failed.reason !== 'AI 降噪失败' || edit.develop?.neural)
    ? failed.reason : undefined
  const blocked = photo && key && (precisionFallbackReason(photo) ||
    (missingModel ? 'AI 降噪不可用，请安装模型' : comparison ? '蒙版显示或效果对比' : failure))
  const active = !!key && !blocked
  const session = useRef<PrecisionWorkspace | null>(null)
  const [result, setResult] = useState<{ key: string; frame: Preview }>()
  // Hold the neutral display only, not a second sensor frame, across a
  // highlight/FBDD switch. A different photo or orientation cannot use it.
  const neutral = useRef<{ id: string; canvas: HTMLCanvasElement } | undefined>(undefined)
  const orientation = JSON.stringify([photo?.id, edit.rotation, edit.mirror, reload])
  useLayoutEffect(() => recent.select(active ? source : undefined), [recent, source, active])
  useEffect(() => {
    setFailed(undefined)
    setResult(undefined)
    return () => {
      session.current?.dispose(recent)
      session.current = null
    }
  }, [key, recent])
  useEffect(() => () => recent.clear(), [recent, project, reload, enabled])
  useEffect(() => {
    const device = desktop
    if (!device?.previewMemory) return
    let generation = 0
    const sample = () => {
      const token = ++generation
      if (!recent.bytes) return
      void device.previewMemory().then(memory => {
        if (generation === token) recent.sample(memory)
      }).catch(() => { if (generation === token) recent.clear() })
    }
    const stop = observePreviewPressure((working, background) => {
      recent.pressure(working, background)
      sample()
    })
    const timer = window.setInterval(sample, 2000)
    return () => {
      generation++
      stop()
      window.clearInterval(timer)
    }
  }, [recent])
  // Keep short mask/compare gestures warm. A prolonged fallback should
  // not pin the alternate sensor and both proxy workers indefinitely.
  useEffect(() => {
    if (active || !key) return
    const timer = window.setTimeout(() => {
      session.current?.dispose()
      session.current = null
      neutral.current = undefined
      setResult(undefined)
    }, 8000)
    return () => window.clearTimeout(timer)
  }, [active, key])
  useEffect(() => { neutral.current = undefined }, [orientation, visible, route])
  useEffect(() => {
    if (!photo || !active) return
    const fail = (error: unknown) => {
      setFailed({ key, reason: precisionFallbackReason(photo, error)! })
      session.current = null
    }
    try {
      session.current ??= new PrecisionWorkspace(photo, recent, (frame) => setResult({ key, frame }), fail)
      session.current.render(edit, draft, hardware)
    } catch (error) {
      fail(error)
    }
  }, [key, edit, draft, hardware, active])
  const frame = active && result?.key === key && result.frame.edit.rotation === edit.rotation &&
    result.frame.edit.mirror === edit.mirror ? result.frame : undefined
  const original = frame?.original
  useEffect(() => {
    if (original && !decodeVariant(edit.develop)) neutral.current = { id: orientation, canvas: original }
  }, [original, orientation])
  const backend = frame?.backend.kind === 'webgpu' ? 'WebGPU' : 'CPU'
  // Pointer movement and render completions are not diagnostic events.
  // Emit only when the source, processing path or noise mode changes.
  const committed = frame && !frame.draft && frame.edit === edit && frame.hardware === hardware
  const reason = frame?.backend.kind === 'cpu' ? frame.backend.reason : ''
  const mode = noiseMode(photo)
  const network = edit.develop?.neural ? edit.develop.model : undefined
  const previous = useRef<{ key: string; path: string } | undefined>(undefined)
  useEffect(() => {
    if (!key || !photo || draft || comparison || (!blocked && !committed)) return
    const path = [blocked, backend, reason, mode, network].join(':')
    if (previous.current?.key === key && previous.current.path === path) return
    previous.current = { key, path }
    if (blocked) reportBlocked(photo, blocked)
    else if (frame) reportPrecision(photo, frame.backend)
  }, [key, draft, comparison, committed, blocked, backend, reason, mode, network])
  const warning = !blocked ? '' : blocked === 'AI 降噪不可用，请安装模型'
    ? tr('缺少 {0}', edit.develop?.model === 'drunet' ? 'DRUNet' : 'NAFNet')
    : blocked?.startsWith('AI 降噪支持长边') ? tr('超出 AI 降噪尺寸')
    : blocked?.startsWith('超出 RGB16') ? tr('超出高精度尺寸')
    : blocked === '无法读取或处理高精度原片' ? tr('原片处理失败') : tr(blocked)
  const status = route === 'off' ? tr('普通处理 · 已关闭自动精度')
    : blocked ? tr('普通处理 · {0}', warning)
    : frame ? tr('高精度 · {0}', backend) + (usesByteAssets(edit) ? ' · ' + tr('含 8 位局部素材或修饰图') : '') : undefined
  return {
    active, status, frame,
    warning: !!blocked,
    waiting: active && (!frame || frame.edit !== edit || frame.hardware !== hardware || frame.draft !== draft),
    before: neutral.current?.id === orientation ? neutral.current.canvas : undefined,
    // A failed precision source must not trigger an automatic inspection
    // retry every time the viewport changes.
    failed: !!key && (missingModel || !!failure),
  }
}
