import { tr } from '../../i18n/index'
import { useEffect, useState } from 'react'
import { desktop } from '../../platform/desktop'
import { cutoutLabels, isMatteQuality } from '../../engine/masks/cutout'
import {
  inferenceStats,
  preferredAdapter,
  setPreferredAdapter,
  samplingEnabled,
  setSamplingEnabled,
} from '../../platform/models'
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
  const [sampling, sample] = useState(samplingEnabled)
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
  const decisions = { sample: '采集中', measured: '按实测选择', manual: '手动', default: '按可用性选择' }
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
          <option value="auto">{tr('自动')}</option>
          {devices?.map(({ key, deviceId, gpu }) => (
            <option key={key} value={key}>
              GPU {deviceId} · {gpu}
            </option>
          ))}
          <option value="cpu">{tr('仅使用 CPU')}</option>
        </select>
      </label>
      <small role="status">
        {failed ? (
          tr('无法保存设备选择，请检查本机存储权限。')
        ) : !enabled ? (
          tr('显卡加速已关闭，常规 AI 使用 CPU。')
        ) : preference === 'cpu' ? (
          tr('常规 AI 使用 CPU，调色预览仍可使用显卡。')
        ) : devices === undefined ? (
          tr('正在检测 DirectX 12 设备…')
        ) : devices === null ? (
          tr('无法读取显卡列表，将尝试默认 DirectML 设备，失败时使用 CPU。')
        ) : !devices.length ? (
          tr('未发现可用的 DirectML 显卡，常规 AI 使用 CPU。')
        ) : chosen ? (
          <>
            GPU {chosen.deviceId} {tr('· 专用显存')} {memory(chosen.vramGiB)} {tr('· 共享内存上限')}{' '}
            {memory(chosen.sharedGiB)} · {tr('下次推理使用所选显卡，不支持时转 CPU。')}
          </>
        ) : (
          <>
            {preference !== 'auto' && tr('上次选择的显卡不可用，已转为自动。')}
            {tr(
              sampling
                ? '自动按模型和设备选择 DirectML 或 CPU，部分轻量任务参考本机实测。失败时尝试其他可用设备或 CPU。'
                : '按可用性尝试 DirectML 或 CPU，不使用本机性能记录。',
            )}
          </>
        )}
      </small>
      <label>
        <input
          type="checkbox"
          checked={sampling}
          onChange={(event) => {
            const value = event.target.checked
            try {
              setSamplingEnabled(value)
              sample(value)
              warn(false)
            } catch {
              warn(true)
            }
          }}
        />
        {tr('用本机推理记录优化自动选择')}
      </label>
      <small>{tr('仅在本机记录耗时和内存变化，不保存照片。关闭后停止读取和写入这些记录。')}</small>
      {stats.length > 0 && (
        <>
          <b>{tr('最近一次推理')}</b>
          {stats.map(([task, result]) => (
            <p key={task}>
              {task === 'matte' && isMatteQuality(result.variant)
                ? tr(cutoutLabels[result.variant])
                : tr(tasks[task as VisionTask])}{' '}
              · {tr(result.backend)}
              {result.deviceId !== undefined && ' · GPU ' + result.deviceId} · {result.ms} ms
              {result.selection && ' · ' + tr(decisions[result.selection])}
              {result.cold !== undefined && ' · ' + tr(result.cold ? '首次加载' : '复用会话')}
              {result.memoryMiB !== undefined && ' · ' + tr('进程内存增量约 {0} MiB', result.memoryMiB)}
              {result.fallback && tr('（已切换到可用后端）')}
            </p>
          ))}
        </>
      )}
    </section>
  )
}
