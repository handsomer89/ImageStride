import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Edit, Photo } from '../core/model'
import { decodeVariant, denoiseKey } from '../engine/develop/settings'
import { noiseMode, reportBlocked, reportPrecision } from '../engine/precision/diagnostics'
import { bindExportHistory, sourceKey } from '../engine/precision/input'
import { usesByteAssets, observePrecision, precisionEnabled, precisionFallbackReason, precisionRoute } from '../engine/precision/policy'
import { PrecisionWorkspace, WorkspaceHistory, type Preview } from '../engine/precision/workspace'
import { monitor } from './previewMonitor'
import { rawFitDemand } from '../engine/displayDemand'
import { preferredAdapter } from '../platform/models'
import { denoiseFailure } from '../platform/inferenceError'
import { tr } from '../i18n/index'

export function usePrecisionPhoto(
  current: Photo | undefined, edit: Edit, draft: boolean, hardware: boolean,
  reload: number, visible: boolean, comparison: boolean, missingModel: boolean, project?: string, displayEdge?: { current: number },
  stage?: { current: HTMLElement | null },
) {
  const enabled = useSyncExternalStore(observePrecision, precisionEnabled)
  const [recent] = useState(() => new WorkspaceHistory())
  const photo = current && { ...current, edit }
  const route = photo && precisionRoute(photo)
  const source = visible && photo && route === 'auto' ? sourceKey(photo) : ''
  const key = source && JSON.stringify([source, reload, project])
  const [failed, setFailed] = useState<{ key: string; reason: string }>()
  const failure = failed?.key === key ? failed.reason : undefined
  const blocked = photo && key && (precisionFallbackReason(photo) ||
    (missingModel ? 'AI 降噪不可用，请安装模型' : comparison ? '蒙版显示或效果对比' : failure))
  const active = !!key && !blocked
  // A model timeout is not a RAW decode failure. Do not automatically send
  // a duplicate 8-bit job or disable precision for the rest of this photo.
  const adapter = hardware && edit.develop?.neural ? preferredAdapter() : undefined
  const pass = denoiseKey(edit, hardware, adapter)
  const [noiseError, setNoiseError] = useState<{ key: string; pass: string; message: string; partial?: boolean }>()
  const noiseFailure = active && noiseError?.key === key && noiseError.pass === pass
    ? noiseError.message : undefined
  useEffect(() => setNoiseError(undefined), [key, pass, missingModel])
  const session = useRef<PrecisionWorkspace | null>(null)
  const onFit = useCallback((edge: number, controller: AbortController) => {
    session.current?.fit(edge, controller)
  }, [key])
  const [result, setResult] = useState<{ key: string; frame: Preview }>()
  const frame = active && result?.key === key && result.frame.edit.rotation === edit.rotation &&
    result.frame.edit.mirror === edit.mirror ? result.frame : undefined
  const [opening, setOpening] = useState<{ key: string; reading: boolean }>()
  // Hold the neutral display only, not a second sensor frame, across a
  // highlight/FBDD switch. A different photo or orientation cannot use it.
  const neutral = useRef<{ id: string; canvas: HTMLCanvasElement } | undefined>(undefined)
  const orientation = JSON.stringify([photo?.id, edit.rotation, edit.mirror, reload, project])
  useLayoutEffect(() => recent.select(active ? source : undefined), [recent, source, active])
  useEffect(() => {
    setFailed(undefined)
    setResult(undefined)
    setOpening(undefined)
    return () => {
      session.current?.dispose(recent)
      session.current = null
    }
  }, [key, recent])
  useEffect(() => {
    const unbind = bindExportHistory(recent)
    return () => { unbind(); recent.clear() }
  }, [recent, project, reload, enabled])
  useEffect(() => monitor?.((memory, working, background) => {
    recent.pressure(working, background, memory)
    session.current?.pressure(memory, working, background)
  }), [recent])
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
    if (!photo || !active) {
      session.current?.suspend()
      return
    }
    if (noiseFailure) {
      // On an initial load there may be no previous display to hold. Render
      // the remaining edits from this same linear source, never the embedded
      // JPEG. Keep the saved settings and the explicit model retry intact.
      if (session.current && edit.develop && (!frame || frame.draft || noiseError?.partial)) {
        if (!noiseError?.partial) setNoiseError(prev => prev && { ...prev, partial: true })
        session.current.render({ ...edit, develop: { ...edit.develop, neural: 0 } }, draft, hardware)
      }
      return
    }
    const fail = (error: unknown, pass?: string) => {
      if (pass) {
        setNoiseError({ key, pass, message: denoiseFailure(error) })
        return
      }
      setFailed({ key, reason: precisionFallbackReason(photo, error)! })
      session.current = null
    }
    try {
      if (!session.current) {
        const pane = photo.raw && stage?.current
        const demand = pane ? rawFitDemand(photo, pane.clientWidth, pane.clientHeight, window.devicePixelRatio || 1) : 0
        session.current = new PrecisionWorkspace(photo, recent, (frame) => setResult({ key, frame }), fail,
          () => setOpening({ key, reading: true }), demand)
      }
      session.current.render(edit, draft, hardware, adapter, displayEdge?.current)
    } catch (error) {
      fail(error)
    }
  }, [key, edit, draft, hardware, adapter, active, noiseFailure])
  // A revision check on a warm switch is not a new original read. Avoid
  // flashing a loading notice for it, even for a saved AI-denoised frame.
  const restoring = active && !noiseFailure && !frame && opening?.key !== key
  useEffect(() => {
    if (!restoring) return
    const timer = window.setTimeout(() => setOpening({ key, reading: false }), 180)
    return () => window.clearTimeout(timer)
  }, [key, restoring])
  const original = frame?.original
  useEffect(() => {
    if (original && !decodeVariant(edit.develop)) neutral.current = { id: orientation, canvas: original }
  }, [original, orientation])
  const backend = frame?.backend.kind === 'webgpu' ? 'WebGPU' : 'CPU'
  // Pointer movement and render completions are not diagnostic events.
  // Emit only when the source, processing path or noise mode changes.
  const committed = frame && !frame.draft && frame.edit === edit && frame.hardware === hardware && frame.adapter === adapter
  const reason = frame?.backend.kind === 'cpu' ? frame.backend.reason : ''
  const mode = noiseMode(photo)
  const network = edit.develop?.neural ? edit.develop.model : undefined
  const problem = noiseFailure ? 'AI 降噪失败' : blocked
  const previous = useRef<{ key: string; path: string } | undefined>(undefined)
  useEffect(() => {
    if (!key || !photo || draft || comparison || (!problem && !committed)) return
    const path = [problem, backend, reason, mode, network].join(':')
    if (previous.current?.key === key && previous.current.path === path) return
    previous.current = { key, path }
    if (problem) reportBlocked(photo, problem)
    else if (frame) reportPrecision(photo, frame.backend)
  }, [key, draft, comparison, committed, problem, backend, reason, mode, network])
  const warning = !blocked ? '' : blocked === 'AI 降噪不可用，请安装模型'
    ? tr('缺少 {0}', edit.develop?.model === 'drunet' ? 'DRUNet' : 'NAFNet')
    : blocked?.startsWith('AI 降噪支持长边') ? tr('超出 AI 降噪尺寸')
    : blocked?.startsWith('超出 RGB16') ? tr('超出高精度尺寸')
    : blocked === '无法读取或处理高精度原片' ? tr('原片处理失败') : tr(blocked)
  const status = route === 'off' ? tr('普通处理 · 已关闭自动精度')
    : blocked ? tr('普通处理 · {0}', warning)
    : frame ? tr('高精度 · {0}', backend) + (usesByteAssets(edit) ? ' · ' + tr('含 8 位局部素材或修饰图') : '') : undefined
  const notice = noiseFailure && noiseError?.partial
    ? noiseFailure === 'AI 降噪超时，预览尚未更新'
      ? 'AI 降噪超时，预览仅显示其他调整'
      : 'AI 降噪失败，预览仅显示其他调整'
    : noiseFailure
  return {
    active, status, frame, noiseFailure: notice, restoring, onFit,
    reading: opening?.key === key && opening.reading,
    retryNoise: noiseFailure ? () => setNoiseError(undefined) : undefined,
    warning: !!blocked,
    waiting: active && !noiseFailure && (!frame || frame.edit !== edit || frame.hardware !== hardware ||
      frame.adapter !== adapter || frame.draft !== draft),
    before: neutral.current?.id === orientation ? neutral.current.canvas : undefined,
    // A failed precision source must not trigger an automatic inspection
    // retry every time the viewport changes.
    failed: !!key && (missingModel || !!failure),
  }
}
