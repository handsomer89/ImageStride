import { tr } from '../../i18n/index'
import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  Box,
  ChevronRight,
  FolderOpen,
  Cpu,
  Gpu,
  HardDrive,
  Leaf,
  Library,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Stethoscope,
} from 'lucide-react'
import { desktop, type RawCacheState } from '../../platform/desktop'
import type { PerformanceProfile } from '../../platform/generation'
import { recommendedSize } from '../../engine/generation/quality'
import { messageOf, useGeneration } from '../generation/GenerationModels'
import { chooseBundle } from '../../platform/models'
import QuickDownload, { bytes } from '../models/QuickDownload'
import { ModelButton, useModels, type OpenModels } from '../models/ModelCenter'
import { LanguagePicker, Updates, type Preferences } from './Updates'
import AppearanceSettings from './AppearanceSettings'
import ModelFolders from './ModelFolders'
import Diagnostics from './Diagnostics'
import HubSettings from './HubSettings'
import { observePrecision, precisionEnabled, setPrecisionEnabled } from '../../engine/precision/policy'
import './settings.css'

function PrecisionSetting() {
  const automatic = useSyncExternalStore(observePrecision, precisionEnabled)
  return (
    <details className="is-raw-startup">
      <summary>{tr('高级 · 图像处理精度')}</summary>
      <div className="is-raw-cache">
        <label>
          <input type="checkbox" checked={automatic} onChange={e => setPrecisionEnabled(e.target.checked)} />
          {tr('自动选择精度')}
        </label>
      </div>
      <p>{tr('新导入的兼容 RAW 和 16 位 PNG 优先使用高精度。旧照片不变。')}</p>
    </details>
  )
}

export const resourceNames = { auto: '自动', economy: '节省资源', balanced: '均衡', fast: '连续精修' }
function RawCacheSetting() {
  const [cache, setCache] = useState<RawCacheState>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  useEffect(() => {
    void desktop?.rawCache?.().then(setCache, () => setError(true))
  }, [])
  if (!desktop?.rawCache) return null
  async function change(enabled: boolean) {
    if (!cache) return
    setCache({ ...cache, enabled, retained: false })
    setBusy(true)
    setError(false)
    try {
      setCache(await desktop!.rawCache(enabled))
    } catch {
      // Disabling can succeed even if the filesystem denies deletion.
      setCache(await desktop!.rawCache().catch(() => undefined))
      setError(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="is-raw-startup">
      <div className="is-raw-cache">
        <label>
          <input
            type="checkbox"
            checked={cache?.enabled ?? false}
            disabled={busy || !cache}
            onChange={(event) => void change(event.target.checked)}
          />
          {tr('RAW 启动缓存')}
        </label>
        {cache && (
          <span>
            {tr('最多 1 张 ·')} {cache.limitMiB} MiB
          </span>
        )}
      </div>
      <p>
        {tr('全尺寸 8 位图像在本机未加密保存。取消勾选即清除。')}
      </p>
      {cache?.retained && (
        <button disabled={busy} onClick={() => void change(false)}>
          {tr('清除本机保留的旧 RAW 缓存')}
        </button>
      )}
      {error && <p role="alert">{tr('无法读取或更新 RAW 缓存，请检查本机目录权限。')}</p>}
    </section>
  )
}

function GenerationPerformance() {
  const { state: s, update, error, warn } = useGeneration()
  const [changing, pending] = useState(false)
  if (!s) return <p>{tr(error) || tr('正在读取本机硬件…')}</p>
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
      <h4>{tr('生成模型资源')}</h4>
      <div className="is-machine">
        <Cpu size={18} />
        <span>
          {s.engine?.device === 'cpu' ? tr('生成设备 · CPU') : (hardware.gpu ?? tr('未确认显卡型号'))}
        </span>
        <b>
          {s.engine?.device === 'cpu'
            ? tr('使用系统内存')
            : hardware.vramGiB
              ? tr('{0} GiB 专用显存', hardware.vramGiB.toFixed(1))
              : tr('保守配置')}
        </b>
        <HardDrive size={18} />
        <span>{tr('系统内存')}</span>
        <b>{hardware.ramGiB.toFixed(1)} GiB</b>
      </div>
      <div className="is-perf-modes" role="group" aria-label={tr('生成资源策略')}>
        {(Object.keys(resourceNames) as PerformanceProfile[]).map((key) => (
          <button
            key={key}
            disabled={busy}
            aria-pressed={s.performance === key}
            onClick={() => void setPreference(key)}
          >
            {tr(resourceNames[key])}
          </button>
        ))}
      </div>
      <p>
        {tr(
          '当前为{0}，大图自动生成档位 {1}。',
          tr(resourceNames[plan.id]),
          recommendedSize(plan.resolution, hardware, plan.compact),
        )}
        {tr(plan.reason)}
        {s.compact ? tr('为节省内存，当前限制后台保留的模型权重。') : ''}
      </p>
      {plan.recommendInt4 && <p>{tr('建议在生成模型中查看 INT4 轻量方案，需另行安装。')}</p>}
      <div className="is-cache-row">
        <span role="status">
          {s.running
            ? tr('正在本机生成')
            : cache.resident
              ? tr('{0}中保留生成模型', cache.mode === 'gpu' ? tr('显存') : tr('内存'))
              : tr('生成模型未驻留')}
        </span>
        <button disabled={busy || !cache.resident} onClick={() => void setPreference('release')}>
          <RefreshCw size={13} />
          {tr('立即释放')}
        </button>
      </div>
      <p>{tr('调整资源策略时会释放当前保留的权重。退出软件会结束本机引擎，已下载的模型留在磁盘。')}</p>
      {error && <p role="alert">{tr(error)}</p>}
    </section>
  )
}

function EverydayModels({ open, dismiss }: { open: OpenModels; dismiss?: () => void }) {
  const library = useModels()
  const selected = library.plans?.find((plan) => plan.tier === library.tier)
  const transferring = selected?.ids.some((id) =>
    ['queued', 'downloading', 'checking'].includes(library.state[id]?.state ?? ''),
  )
  return (
    <>
      <div className="mc-bundles" role="group" aria-label={tr('常用模型')}>
        {library.plans?.map(({ tier, bytes: size }) => {
          const light = tier === 'light'
          const title = tr(light ? '轻量模型' : '精细模型')
          const summary = tr(light ? '轻量姿态与超分' : '精细姿态与超分、降噪、匀肤')
          return (
            <button
              key={tier}
              type="button"
              aria-label={title}
              aria-description={bytes(size) + ' · ' + summary}
              aria-pressed={tier === library.tier}
              disabled={transferring}
              onClick={() => chooseBundle(tier)}
            >
              <span><strong>{title}</strong> {bytes(size)}</span>
              <small>{summary}</small>
            </button>
          )
        })}
      </div>
      {selected || !library.plans?.length ? (
        <QuickDownload
          library={library}
          ids={selected?.ids ?? []}
          bundle
          customize={() => open()}
          dismiss={dismiss}
        />
      ) : (
        <section className="mc-quick">
          <p>{tr('选择一组查看清单，确认后联网下载。')}</p>
          <div className="mc-quick-actions">
            <button type="button" onClick={() => open()}>{tr('自定义或导入')}</button>
            {dismiss && <button type="button" onClick={dismiss}>{tr('暂不下载')}</button>}
          </div>
        </section>
      )}
      <button
        className="mc-generation-link"
        aria-label={tr('生成模型')}
        onClick={() => open([], 'generation')}
        aria-haspopup="dialog"
      >
        <Sparkles size={18} />
        <span>
          <b>{tr('生成模型')}</b>
          <small>
            {tr('千问约 10.45–16.10 GiB，另需生成引擎。')}
          </small>
        </span>
        <ChevronRight size={15} />
      </button>
      {desktop?.modelLocations && <ModelFolders transferring={!!transferring} />}
    </>
  )
}

export type SettingsPage = '外观' | '常用模型' | '性能' | '共享库' | '更新'

export default function Settings({
  page,
  onPage,
  dismiss,
  prefs,
  blocked,
  unsaved,
  openModels,
  openDevice,
  accelerated,
  renderer,
  projectDirectory,
  changeProjectDirectory,
}: {
  page: SettingsPage
  dismiss?: () => void
  prefs?: Preferences
  blocked?: boolean
  unsaved?: boolean
  onPage: (page: SettingsPage) => void
  openModels: OpenModels
  openDevice: () => void
  accelerated: boolean
  renderer?: string
  projectDirectory?: string
  changeProjectDirectory?: () => void
}) {
  const [detail, setDetail] = useState<'diagnostics' | 'back'>()
  return (
    <div className="is-preferences">
      {desktop && (
        <nav>
          {(
            [
              ['外观', Leaf],
              ['常用模型', Box],
              ['共享库', Library],
              ['更新', RefreshCw],
              ['性能', SlidersHorizontal],
            ] as const
          ).map(([name, Icon]) => (
            <button
              disabled={prefs?.locked}
              key={name}
              aria-pressed={page === name}
              onClick={() => {
                setDetail(undefined)
                onPage(name)
              }}
            >
              <Icon size={15} />
              {tr(name === '性能' ? '高级设置' : name)}
              {name === '更新' && prefs?.state?.version && (
                <span className="is-update-badge" aria-hidden="true" />
              )}
            </button>
          ))}
        </nav>
      )}
      {page === '外观' ? (
        <>
          {prefs && <LanguagePicker prefs={prefs} />}
          <AppearanceSettings />
          {!desktop && <PrecisionSetting />}
        </>
      ) : page === '常用模型' ? (
        <EverydayModels open={openModels} dismiss={dismiss} />
      ) : page === '更新' && prefs ? (
        <Updates prefs={prefs} blocked={!!blocked} unsaved={!!unsaved} />
      ) : page === '性能' && detail === 'diagnostics' && desktop?.diagnostics ? (
        <Diagnostics request={desktop.diagnostics} back={() => setDetail('back')} />
      ) : page === '性能' ? (
        <>
          {desktop && (
            <div className="is-settings-actions">
              <ModelButton open={openModels} />
              <button
                onClick={openDevice}
                title={tr(renderer)}
                aria-label={tr('GPU 加速')}
                aria-haspopup="dialog"
                data-backend={accelerated ? 'GPU' : 'CPU'}
              >
                <Gpu size={18} />
                <span>
                  <b>{tr('GPU 加速')}</b>
                  <small>
                    {accelerated ? tr('GPU 预览') : tr('CPU 预览')} ·{' '}
                    {desktop.memoryProfile === 'auto' && !desktop.limitDetail
                      ? tr('自动 · {0} px', desktop.compact ? '2048' : '3072')
                      : desktop.compact ? tr('节省内存') : tr('标准模式')}
                  </small>
                </span>
                <ChevronRight size={15} />
              </button>
              {desktop.diagnostics && (
                <button
                  className="is-diagnostic-entry"
                  aria-label={tr('故障诊断')}
                  autoFocus={detail === 'back'}
                  onClick={() => setDetail('diagnostics')}
                >
                  <Stethoscope size={18} />
                  <b>{tr('故障诊断')}</b>
                  <ChevronRight size={15} />
                </button>
              )}
            </div>
          )}
          {projectDirectory && changeProjectDirectory && (
            <button
              className="is-project-directory"
              aria-label={tr('默认项目目录')}
              title={projectDirectory}
              onClick={changeProjectDirectory}
            >
              <FolderOpen size={17} />
              <b>{tr('默认项目目录')}</b>
              <span dir="auto">{projectDirectory}</span>
              <ChevronRight size={15} />
            </button>
          )}
          <RawCacheSetting />
          <GenerationPerformance />
          <PrecisionSetting />
        </>
      ) : (
        <HubSettings />
      )}
    </div>
  )
}
