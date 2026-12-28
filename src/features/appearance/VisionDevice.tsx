import { tr } from '../../i18n/index'
import { useEffect, useState } from 'react'
import { desktop } from '../../platform/desktop'
import { cutoutLabels, isMatteQuality } from '../../engine/masks/cutout'
import { inferenceStats, preferredAdapter, setPreferredAdapter } from '../../platform/models'
import type { GpuAdapter, VisionTask } from '../../platform/modelTypes'

const tasks: Record<VisionTask, string> = {
  faces: '合照增强',
  matte: '精细抠图',
  blemish: 'AI 祛瑕',
  tone: 'AI 匀肤',
  detail: 'AI 超清',
  identity: '人物匹配',
  depth: '场景深度',
  denoise: 'AI 降噪',
  object: '点选物体',
}

function memory(gib: number) {
  return gib < 1 ? Math.round(gib * 1024) + ' MiB' : gib.toFixed(1) + ' GiB'
}

export default function VisionDevice({ enabled }: { enabled: boolean }) {
  const [devices, ready] = useState<GpuAdapter[] | null>()
  const [preference, select] = useState(preferredAdapter)
  const [failed, warn] = useState(false)
  useEffect(() => {
    let active = true
    desktop?.modelAdapters().then(
      (list) => active && ready(list ?? null),
      () => active && ready(null),
    )
    return () => {
      active = false
    }
  }, [])
  const chosen = devices?.find((item) => item.key === preference)
  const automatic = !chosen && preference !== 'cpu'
  const current = chosen ?? devices?.[0]
  const stats = Object.entries(inferenceStats)
  return (
    <section className="vision-device" aria-label={tr('常规 AI 加速')}>
      <label>
        {tr('常规 AI 设备')}
        <select
          aria-label={tr('常规 AI 设备')}
          disabled={!enabled || devices === undefined}
          value={automatic ? 'auto' : preference}
          onChange={(e) => {
            try {
              setPreferredAdapter(e.target.value)
              select(e.target.value)
              warn(false)
            } catch {
              warn(true)
            }
          }}
        >
          <option value="auto">
            {devices?.length ? tr('自动 · 优先 {0}', devices[0].gpu) : tr('自动')}
          </option>
          {devices?.map(({ key, deviceId, gpu }) => (
            <option key={key} value={key}>GPU {deviceId} · {gpu}</option>
          ))}
          <option value="cpu">{tr('仅使用 CPU')}</option>
        </select>
      </label>
      <small role="status">
        {failed ? '无法保存设备选择，请检查本机存储权限。'
          : !enabled ? '显卡加速已关闭，常规 AI 使用 CPU。'
          : preference === 'cpu' ? '常规 AI 使用 CPU，调色预览仍可使用显卡。'
          : devices === undefined ? '正在检测 DirectX 12 设备…'
          : devices === null ? '无法读取显卡列表，将尝试默认 DirectML 设备，失败时使用 CPU。'
          : !current ? '未发现支持 DirectX 12 的显卡，常规 AI 使用 CPU。'
          : <>
              {automatic && preference !== 'auto' && tr('上次选择的显卡不可用，已转为自动。')}
              GPU {current.deviceId} {tr('· 专用显存')} {memory(current.vramGiB)} {tr('· 共享内存上限')} {memory(current.sharedGiB)}。
              {automatic ? tr('优先尝试专用显存较大的显卡，均不可用时转 CPU。') : tr('下次推理使用所选显卡，不支持时转 CPU。')}
            </>}
      </small>
      {stats.length > 0 && (
        <>
          <b>{tr('最近一次推理')}</b>
          {stats.map(([task, result]) => (
            <p key={task}>
              {task === 'matte' && isMatteQuality(result.variant)
                ? tr(cutoutLabels[result.variant])
                : tr(tasks[task as VisionTask])} · {tr(result.backend)}
              {result.deviceId !== undefined && ' · GPU ' + result.deviceId} · {result.ms} ms
              {result.fallback && tr('（显卡不可用，已回退）')}
            </p>
          ))}
        </>
      )}
    </section>
  )
}
