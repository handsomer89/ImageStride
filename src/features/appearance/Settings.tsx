import { useEffect, useState } from 'react'
import { ChevronRight, Cpu, Gpu, HardDrive, Leaf, Library, RefreshCw } from 'lucide-react'
import { desktop } from '../../platform/desktop'
import type { PerformanceProfile } from '../../platform/generation'
import { recommendedSize } from '../../engine/generation/quality'
import { messageOf, useGeneration } from '../generation/GenerationModels'
import { ModelButton, type OpenModels } from '../models/ModelCenter'
import AppearanceSettings from './AppearanceSettings'
import HubSettings from './HubSettings'
import './settings.css'

export const resourceNames = { auto: '自动', economy: '节省资源', balanced: '均衡', fast: '连续精修' }
function RawCacheSetting() {
  const [cache, setCache] = useState<{ enabled: boolean; limitMiB: number }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  useEffect(() => {
    void desktop?.rawCache?.().then(setCache, () => setError(true))
  }, [])
  if (!desktop?.rawCache) return null
  return (
    <section className="is-raw-startup">
      <div className="is-raw-cache">
        <label>
          <input
            type="checkbox"
            checked={cache?.enabled ?? false}
            disabled={busy || !cache}
            onChange={async (event) => {
              if (!cache) return
              const enabled = event.target.checked
              setCache({ ...cache, enabled })
              setBusy(true)
              setError(false)
              try {
                setCache(await desktop!.rawCache(enabled))
              } catch {
                setCache(cache)
                setError(true)
              } finally {
                setBusy(false)
              }
            }}
          />
          RAW 启动缓存
        </label>
        {cache && <span>最多 1 张 · {cache.limitMiB} MiB</span>}
      </div>
      <p>正常退出时，在本机保留当前 RAW 的全尺寸解码图，未加密。重开时需有原片。取消勾选会清除缓存。</p>
      {error && <p role="alert">无法读取或更新 RAW 缓存，请检查本机目录权限。</p>}
    </section>
  )
}

function GenerationPerformance() {
  const { state: s, update, error, warn } = useGeneration()
  const [changing, pending] = useState(false)
  if (!s) return <p>{error || '正在读取本机硬件…'}</p>
  const busy = changing || s.busy || s.running || s.cache.busy
  const { plan, hardware, cache } = s
  async function setPreference(p: PerformanceProfile | 'release') {
    pending(true)
    warn('')
    try {
      update(
        await (p === 'release' ? desktop!.generation.models('release') : desktop!.generation.configure(p)),
      )
    } catch (e) {
      warn(messageOf(e))
    } finally {
      pending(false)
    }
  }
  return (
    <section className="is-perf">
      <h4>生成模型资源</h4>
      <div className="is-machine">
        <Cpu size={18} />
        <span>{s.engine?.device === 'cpu' ? '生成设备 · CPU' : hardware.gpu ?? '未确认显卡型号'}</span>
        <b>{s.engine?.device === 'cpu' ? '使用系统内存' :
          hardware.vramGiB ? hardware.vramGiB.toFixed(1) + ' GiB 专用显存' : '保守配置'}</b>
        <HardDrive size={18} />
        <span>系统内存</span>
        <b>{hardware.ramGiB.toFixed(1)} GiB</b>
      </div>
      <div className="is-perf-modes" role="group" aria-label="生成资源策略">
        {(Object.keys(resourceNames) as PerformanceProfile[]).map((key) => (
          <button
            key={key}
            disabled={busy}
            aria-pressed={s.performance === key}
            onClick={() => void setPreference(key)}
          >
            {resourceNames[key]}
          </button>
        ))}
      </div>
      <p>
        当前为{resourceNames[plan.id]}，大图自动生成档位{' '}
        {recommendedSize(plan.resolution, hardware, plan.compact)}。{plan.reason}
        {s.compact ? '当前应用采用节省内存模式，限制后台保留权重。' : ''}
      </p>
      {plan.recommendInt4 && <p>建议在生成模型中查看 INT4 轻量方案，需另行安装。</p>}
      <div className="is-cache-row">
        <span role="status">
          {s.running
            ? '正在本机生成'
            : cache.resident
              ? (cache.mode === 'gpu' ? '显存' : '内存') + '中保留生成模型'
              : '生成模型未驻留'}
        </span>
        <button disabled={busy || !cache.resident} onClick={() => void setPreference('release')}>
          <RefreshCw size={13} />
          立即释放
        </button>
      </div>
      <p>调整资源策略时会释放当前保留的权重。退出软件会结束本机引擎，已下载的模型留在磁盘。</p>
      {error && <p role="alert">{error}</p>}
    </section>
  )
}

export type SettingsPage = '外观' | '性能' | '共享库'

export default function Settings({
  page,
  onPage,
  openModels,
  openDevice,
  accelerated,
  renderer,
}: {
  page: SettingsPage
  onPage: (page: SettingsPage) => void
  openModels: OpenModels
  openDevice: () => void
  accelerated: boolean
  renderer?: string
}) {
  return (
    <div className="is-preferences">
      <div className="is-settings-actions">
        <ModelButton open={openModels} />
        <button
          onClick={openDevice}
          title={renderer}
          aria-label="GPU 加速"
          aria-haspopup="dialog"
          data-backend={accelerated ? 'GPU' : 'CPU'}
        >
          <Gpu size={18} />
          <span>
            <b>GPU 加速</b>
            <small>
              {accelerated ? 'GPU 预览' : 'CPU 预览'} · {desktop?.compact ? '节省内存' : '标准模式'}
            </small>
          </span>
          <ChevronRight size={15} />
        </button>
      </div>
      <nav>
        {(
          [
            ['外观', Leaf],
            ['性能', Cpu],
            ['共享库', Library],
          ] as const
        ).map(([name, Icon]) => (
          <button key={name} aria-pressed={page === name} onClick={() => onPage(name)}>
            <Icon size={15} />
            {name}
          </button>
        ))}
      </nav>
      {page === '外观' ? <AppearanceSettings /> : page === '性能' ? (
        <>
          <RawCacheSetting />
          <GenerationPerformance />
        </>
      ) : <HubSettings />}
    </div>
  )
}
