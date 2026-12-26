import { useState } from 'react'
import { ChevronRight, Cpu, ExternalLink, HardDrive, Leaf, Info, RefreshCw } from 'lucide-react'
import { desktop } from '../../platform/desktop'
import type { PerformanceProfile } from '../../platform/generation'
import { messageOf, useGeneration } from '../generation/GenerationModels'
import AppearanceSettings from './AppearanceSettings'
import agreement from '../../../USER_AGREEMENT.txt?raw'
import license from '../../../LICENSE?raw'
import './settings.css'

const repository = 'https://github.com/handsomer89/ImageStride'

export function About({ legal = true }: { legal?: boolean }) {
  const [error, setError] = useState('')
  return (
    <section className="is-about">
      <div>
        <svg viewBox="0 0 32 28" width="32" height="29" aria-hidden="true">
          <path fill="currentColor" d="M1 24 13 4h8L9 24zm12 0L25 4h7L20 24z" />
        </svg>
        <strong>ImageStride</strong>
        <span>{desktop ? desktop.version + ' · Windows x64' : 'Web'}</span>
      </div>
      <p>
        作者　<strong>handsomer89</strong>
      </p>
      <p>© 2026 handsomer89　·　个人非商业使用免费</p>
      <a
        href={repository}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => {
          if (!desktop) return
          e.preventDefault()
          desktop.projectPage().catch(() => setError('无法启动浏览器，你可以复制地址访问项目主页。'))
        }}
      >
        {repository}
        <ExternalLink size={13} />
      </a>
      {error && <p role="alert">{error}</p>}
      {legal && (
        <>
          <details>
            <summary>用户协议</summary>
            <pre>{agreement}</pre>
          </details>
          <details>
            <summary>个人非商业使用许可 1.0</summary>
            <pre>{license}</pre>
          </details>
          <p>模型、解码器与第三方组件的许可可在「快捷键与帮助」中查阅。</p>
        </>
      )}
    </section>
  )
}

export const resourceNames = { auto: '自动', economy: '节省资源', balanced: '均衡', fast: '连续精修' }
export function GenerationPerformance({ manage }: { manage: () => void }) {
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
        <span>{hardware.gpu ?? '未识别到 NVIDIA 显卡'}</span>
        <b>{hardware.vramGiB ? hardware.vramGiB.toFixed(1) + ' GiB 显存' : '保守配置'}</b>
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
        当前为{resourceNames[plan.id]}，默认生成档位 {plan.resolution}。{plan.reason}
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
      <button className="is-device-link" onClick={manage}>
        硬件加速与编辑器内存设置 <ChevronRight size={14} />
      </button>
      {error && <p role="alert">{error}</p>}
    </section>
  )
}

export default function Settings({
  manage,
  initial = '外观',
}: {
  manage: () => void
  initial?: '外观' | '性能' | '关于'
}) {
  const [page, setPage] = useState(initial)
  return (
    <div className="is-preferences">
      <nav>
        {(
          [
            ['外观', Leaf],
            ['性能', Cpu],
            ['关于', Info],
          ] as const
        ).map(([name, Icon]) => (
          <button key={name} aria-pressed={page === name} onClick={() => setPage(name)}>
            <Icon size={15} />
            {name}
          </button>
        ))}
      </nav>
      {page === '外观' ? (
        <>
          <AppearanceSettings />
          <p>只改变工作区控件和选中标记，照片与导出颜色保持不变。</p>
        </>
      ) : page === '性能' ? (
        <GenerationPerformance manage={manage} />
      ) : (
        <About />
      )}
    </div>
  )
}
