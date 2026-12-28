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
import type { GpuAdapter, VisionRuntime, VisionTask } from '../../platform/modelTypes'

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

function provider(device: GpuAdapter) {
  if (device.provider === 'coreml') return 'CoreML'
  return (device.provider === 'cuda' ? 'CUDA' : 'DirectML') + ' · GPU ' + device.deviceId
}

function CudaRuntime({ enabled, refresh }: { enabled: boolean; refresh: () => void }) {
  const [runtime, update] = useState<VisionRuntime>()
  const [pending, wait] = useState(false)
  const busy = runtime?.state === 'downloading' || runtime?.state === 'checking'
  useEffect(() => {
    let active = true
    let timer: number
    const poll = async () => {
      const status = await desktop?.visionRuntime?.('status').catch(() => undefined)
      if (!active) return
      update(status)
      if (status?.state === 'downloading' || status?.state === 'checking' || pending)
        timer = window.setTimeout(poll, 750)
    }
    void poll()
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [busy, pending])
  if (!runtime || !desktop?.visionRuntime) return null
  const { state, size, percent } = runtime
  const check = state === 'dependencies' || state === 'ready'
  const notes = {
    missing: tr('可选。需要兼容的 NVIDIA 驱动、CUDA 13 和 cuDNN 9。'),
    invalid: tr('执行器校验失败，已停用。重新下载时将隔离原目录。'),
    failed: tr('下载或校验失败。请检查网络与磁盘空间后重试。'),
    prerequisites: tr('未检测到兼容的 NVIDIA 设备、CUDA 13 或 cuDNN 9，尚未下载。'),
    dependencies: tr('执行器已安装，当前不可用。请检查 NVIDIA 驱动、CUDA 13 和 cuDNN 9。'),
    ready: tr('执行器可用。可在常规 AI 设备中选择 CUDA 或自动。'),
    checking: tr('正在检测执行器…'),
    downloading: tr('正在下载并校验…') + ' ' + percent + '%',
  }
  const perform = async () => {
    if (state === 'downloading') {
      await desktop?.visionRuntime?.('cancel').catch(() => {})
      return
    }
    wait(true)
    try {
      const result = await desktop?.visionRuntime?.(check ? 'check' : 'install')
      update(result)
      refresh()
    } catch {
      update({ ...runtime, state: 'failed' })
    } finally {
      wait(false)
    }
  }
  return (
    <>
      <b>NVIDIA CUDA · ONNX Runtime</b>
      <small role="status">{notes[state]}</small>
      <button
        type="button"
        disabled={state !== 'downloading' && (!enabled || pending || busy)}
        onClick={() => void perform()}
      >
        {state === 'downloading' ? tr('取消') : check ? tr('重新检测') : tr('检测并下载（{0} MiB）', size)}
      </button>
    </>
  )
}

export default function VisionDevice({ enabled }: { enabled: boolean }) {
  const [devices, ready] = useState<GpuAdapter[] | null>()
  const [preference, select] = useState(preferredAdapter)
  const [sampling, sample] = useState(samplingEnabled)
  const [failed, warn] = useState(false)
  const [revision, refresh] = useState(0)
  useEffect(() => {
    let active = true
    desktop?.modelAdapters().then(
      (list) => active && ready(list ?? null),
      () => active && ready(null),
    )
    return () => {
      active = false
    }
  }, [revision])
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
          {devices?.map((device) => (
            <option key={device.key} value={device.key}>
              {provider(device)} · {device.gpu}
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
          tr('正在检测可用的 AI 设备…')
        ) : devices === null ? (
          tr('无法读取显卡列表，常规 AI 使用 CPU。')
        ) : !devices.length ? (
          tr('未发现可用的加速设备，常规 AI 使用 CPU。')
        ) : chosen ? (
          <>
            {provider(chosen)}{' '}
            {chosen.provider === 'coreml'
              ? tr('由系统分配计算与统一内存。')
              : tr('· 专用显存') + ' ' + memory(chosen.vramGiB)}
            {!chosen.provider && ' ' + tr('· 共享内存上限') + ' ' + memory(chosen.sharedGiB)}
            {' · '}{tr('不支持时用 CPU。')}
          </>
        ) : (
          <>
            {preference !== 'auto' && tr('上次选择的显卡不可用，已转为自动。')}
            {tr(
              sampling
                ? '自动选择显卡或 CPU。'
                : '按可用性选择显卡或 CPU。',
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
      <small>{tr('仅在本机记录耗时和内存变化。')}</small>
      <CudaRuntime enabled={enabled} refresh={() => refresh((value) => value + 1)} />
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
