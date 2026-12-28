import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Edit, Photo } from '../core/model'
import { decodeVariant } from '../engine/develop/settings'
import { sourceKey } from '../engine/precision/input'
import { usesByteAssets, observePrecision, precisionEnabled, precisionFallbackReason, precisionRoute } from '../engine/precision/policy'
import { PrecisionWorkspace, type Preview } from '../engine/precision/workspace'
import { tr } from '../i18n/index'

export function usePrecisionPhoto(
  current: Photo | undefined, edit: Edit, draft: boolean, hardware: boolean,
  reload: number, visible: boolean, comparison: boolean, missingModel: boolean,
) {
  useSyncExternalStore(observePrecision, precisionEnabled)
  const photo = current && { ...current, edit }
  const route = photo && precisionRoute(photo)
  const key = visible && photo && route === 'auto' ? sourceKey(photo) + ':' + reload : ''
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
  useEffect(() => {
    setFailed(undefined)
    setResult(undefined)
    return () => {
      session.current?.dispose()
      session.current = null
    }
  }, [key])
  useEffect(() => { neutral.current = undefined }, [orientation, visible, route])
  useEffect(() => {
    if (!photo || !active) return
    const fail = (error: unknown) => {
      setFailed({ key, reason: precisionFallbackReason(photo, error)! })
      session.current = null
    }
    try {
      session.current ??= new PrecisionWorkspace(photo, (frame) => setResult({ key, frame }), fail)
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
  const status = route === 'off' ? tr('普通处理 · 已关闭自动精度')
    : blocked ? tr('普通处理 · {0}', tr(blocked) + (blocked === 'AI 降噪不可用，请安装模型'
      ? ' · ' + (edit.develop?.model === 'drunet' ? 'DRUNet' : 'NAFNet') : ''))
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
