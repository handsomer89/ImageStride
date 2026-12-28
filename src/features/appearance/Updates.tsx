import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Download, ExternalLink, RefreshCw } from 'lucide-react'
import { changeLanguage, languages, languageOf, locale, tr, type Language } from '../../i18n/index'
import { desktop } from '../../platform/desktop'
import type { UpdateSnapshot } from '../../platform/updates'
import { flush } from '../../platform/storage'

const autoKey = 'imagestride.updates.auto'
function autoPreference() {
  try {
    const saved = localStorage.getItem(autoKey)
    return saved === null || saved === '1'
  } catch {
    // If storage is unreadable, an earlier opt-out may still exist.
    return false
  }
}

// The Studio stays mounted. No reload or project/history reinitialization,
// and closing Settings doesn't stop an explicitly requested transfer.
export function usePreferences() {
  const [language, setLanguage] = useState(locale)
  const [unsaved, warn] = useState(false)
  const [auto, setAuto] = useState(autoPreference)
  const [state, receive] = useState<UpdateSnapshot>()
  const [checked, timestamp] = useState<Date>()
  const [error, report] = useState('')
  const api = desktop?.updates
  const [locked, lock] = useState(false)

  useLayoutEffect(() => {
    document.documentElement.lang = language
    document.title = tr('ImageStride · 摄影工作台')
    void desktop?.setLanguage?.(language).catch(() => warn(true))
  }, [language])

  function choose(next: Language) {
    warn(!changeLanguage(next))
    setLanguage(next)
  }
  function toggle(enabled: boolean) {
    try {
      localStorage.setItem(autoKey, enabled ? '1' : '0')
      setAuto(enabled)
      report('')
    } catch {
      report('无法保存自动检查设置，请检查本机存储。')
    }
  }
  async function run(action: () => Promise<unknown>) {
    report('')
    try {
      await action()
    } catch {
      report('更新服务不可用，请重试。')
    }
  }
  useEffect(() => {
    if (!api) return
    let live = true
    let changed = false
    let checking = false
    const unsubscribe = api.onChange((snapshot) => {
      changed = true
      receive(snapshot)
      if (checking && (snapshot.phase === 'available' || snapshot.phase === 'current')) timestamp(new Date())
      checking = snapshot.phase === 'checking'
    })
    void run(async () => {
      const initial = await api.snapshot()
      if (!live || changed) return
      receive(initial)
      if (initial.phase === 'idle' && autoPreference()) await api.check()
    })
    return () => {
      live = false
      unsubscribe()
    }
  }, [api])
  return { language, choose, unsaved, auto, toggle, state, api, checked, error, run, report, locked, lock }
}
export type Preferences = ReturnType<typeof usePreferences>

export function LanguagePicker({ prefs }: { prefs: Preferences }) {
  return (
    <div className="is-language">
      <label>
        {tr('界面语言')}
        <select value={prefs.language} onChange={(event) => prefs.choose(languageOf(event.target.value))}>
          {Object.entries(languages).map(([code, title]) => (
            <option value={code} key={code} lang={code}>
              {title}
            </option>
          ))}
        </select>
      </label>
      {prefs.unsaved && <small role="alert">{tr('语言仅在本次使用中生效。')}</small>}
    </div>
  )
}

const statuses = {
  idle: '尚未检查',
  checking: '正在检查 GitHub 发布页…',
  current: '已是最新版本',
  available: '发现新版本',
  downloading: '正在下载并校验…',
  ready: '下载完成，文件已校验',
  installing: '正在复核更新，请稍候…',
  error: '更新失败',
}
const errors = {
  unavailable: '最新正式版尚未提供适合此系统和架构的更新包，请稍后再检查。',
  quarantine: '无法确认 macOS 下载隔离保护。请勿打开该文件，请在支持隔离属性的本地磁盘上重新下载。',
  reveal: '无法定位文件，请查看系统下载目录。',
  network: '无法连接 GitHub 或下载中断，请检查网络后重试。',
  invalid: '发布来源、版本或包信息无效，已停止更新。',
  signature: '更新签名缺失或不可信，已停止更新。',
  integrity: '更新文件不完整或已被更改，无法使用。请重新下载。',
  storage: '无法保存更新，请检查可用空间和目录权限。',
  launch: '无法启动更新，请检查文件权限后重试。',
  portable: '无法安全切换免安装目录。请检查空间、权限和额外文件，或使用已校验的 ZIP 手动更新。',
}
const editions = {
  setup: '安装版',
  portable: '免安装版',
  appimage: 'Linux x64 · AppImage',
  dmg: 'macOS ARM64 · DMG',
  manual: '手动更新',
}
const manualSteps = {
  appimage: '将新版 AppImage 放在单独的位置，在文件属性中只为自己添加执行权限，再启动新版。',
  dmg: '打开 DMG，将应用复制到「应用程序」。若 macOS 拦截，请停止安装，不要绕过 Gatekeeper。',
}
const busyMessage = '请先完成编辑、导入、模型任务或导出，再更新。'
const mib = (size: number) => (size / 2 ** 20).toFixed(1) + ' MiB'

export function Updates({
  prefs,
  blocked,
  unsaved,
}: {
  prefs: Preferences
  blocked: boolean
  unsaved: boolean
}) {
  const { state, api, checked, report, locked, lock, run } = prefs
  const reason = unsaved
    ? '项目尚未保存，更新已暂停。请检查磁盘空间和用户目录的写入权限。'
    : blocked
      ? busyMessage
      : ''
  const current = useRef(reason)
  current.current = reason
  if (!api || !state) return <p role="status">{tr(prefs.error || '正在读取更新设置…')}</p>
  const { phase, version, verified, kind, total, received, error } = state
  const manual = kind === 'appimage' || kind === 'dmg'
  const active = phase === 'checking' || phase === 'downloading'
  async function install() {
    if (!api || reason || locked) return
    lock(true)
    report('')
    try {
      // Drain the full autosave queue, including writes queued while waiting.
      // Never offer the regular close dialog's "discard changes" option here.
      await flush()
      if (current.current) return report(current.current)
      const result = await api.requestInstall()
      if (result === 'busy') report(busyMessage)
    } catch {
      report('项目未能确认保存或更新服务不可用，已保留当前工作区。')
    } finally {
      lock(false)
    }
  }
  return (
    <section className="is-update">
      <div className="is-update-line">
        <div>
          <strong>ImageStride {state.current}</strong> · {tr(editions[kind])}
          <small role="status">
            {tr(statuses[phase])} {version && 'v' + version}
          </small>
        </div>
        {active ? (
          <button onClick={() => void run(api.cancel)}>{tr('取消')}</button>
        ) : (
          <button disabled={locked} onClick={() => void run(api.check)}>
            <RefreshCw size={14} />
            {tr(!version && error ? '重试' : '检查更新')}
          </button>
        )}
      </div>
      {checked && (
        <small>
          {tr(
            '上次检查 {0}',
            new Intl.DateTimeFormat(locale(), {
              dateStyle: 'medium',
              timeStyle: 'short',
            }).format(checked),
          )}
        </small>
      )}
      {version && (
        <div className="is-release">
          <b>
            {tr('更新日志')} · {version}
          </b>
          <div className="is-release-notes" tabIndex={0}>
            {state.notes || tr('此版本未提供说明。')}
          </div>
          {!verified ? (
            <p>{tr('当前构建仅提示新版。请到官方发布页核对版本并手动更新。')}</p>
          ) : (
            <>
              {phase === 'downloading' && total && (
                <div className="is-download">
                  <progress aria-label={tr('下载进度')} max={total} value={received ?? 0} />
                  {mib(received ?? 0)} / {mib(total)}
                </div>
              )}
              {phase === 'ready' && manual && (
                <div className="is-update-actions">
                  <button className="primary" onClick={() => void run(api.reveal)}>
                    {tr(kind === 'dmg' ? '在访达中显示已校验的 DMG' : '显示已校验的 AppImage')}
                  </button>
                </div>
              )}
              {phase === 'ready' && !manual && (
                <>
                  <p>
                    {tr(
                      kind === 'portable'
                        ? '将保留旧目录备份并从原位置重启。手动更新时请退出旧版，将 ZIP 完整解压到新空目录。'
                        : '将保存项目，退出并原位升级，再启动新版。',
                    )}
                  </p>
                  {reason && <p role="alert">{tr(reason)}</p>}
                  <div className="is-update-actions">
                    <button className="primary" disabled={locked || !!reason} onClick={() => void install()}>
                      {tr('更新并重启')}
                    </button>
                    {kind === 'portable' && (
                      <button disabled={locked} onClick={() => void run(api.reveal)}>
                        {tr('显示已校验的 ZIP')}
                      </button>
                    )}
                  </div>
                </>
              )}
              {(phase === 'available' || phase === 'error') && (
                <button className="primary" onClick={() => void run(api.download)}>
                  <Download size={14} />
                  {tr(error ? '重新下载' : '下载更新')} {total && mib(total)}
                </button>
              )}
            </>
          )}
          {manual && (
            <>
              <p>{tr('需手动更新。请等待任务完成，保存项目并退出，备份旧版和用户资料。')}</p>
              <p>{tr(manualSteps[kind])} {tr('如需回退，请退出新版并恢复备份。')}</p>
            </>
          )}
        </div>
      )}
      {(prefs.error || error) && <p role="alert">{tr(prefs.error || errors[error!])}</p>}
      <label>
        <input
          type="checkbox"
          checked={prefs.auto}
          disabled={locked}
          onChange={(e) => prefs.toggle(e.target.checked)}
        />
        {tr('自动检查更新')}
      </label>
      <p>{tr('默认在启动时联网检查 GitHub 正式版。关闭后仍可手动检查。不会上传照片或项目，也不会自动下载或安装。')}</p>
      <button className="is-release-link" disabled={locked} onClick={() => void run(api.openReleases)}>
        <ExternalLink size={13} />
        {tr('官方发布页（联网）')}
      </button>
    </section>
  )
}
