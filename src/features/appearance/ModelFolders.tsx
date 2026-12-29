import { FolderOpen, HardDrive, LoaderCircle } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { withIdleVision } from '../../engine/portrait/detect'
import { tr } from '../../i18n/index'
import { desktop } from '../../platform/desktop'
import { refreshModels } from '../../platform/models'
import type { ModelLocations, StorageUsage } from '../../platform/modelTypes'
import { messageOf, weightSize } from '../generation/GenerationModels'

const names = { models: '视觉模型', diffusion: '千问生成模型' }
type Kind = keyof ModelLocations
type Target = { kind: Kind; path: string }
const question = '是否将已下载的模型迁移至新位置？'
const stages = {
  move: '正在校验并迁移模型…',
  check: '正在校验已有模型…',
  cancel: '正在取消…',
  refresh: '正在更新模型状态…',
}

export default function ModelFolders({ transferring }: { transferring?: boolean }) {
  const [paths, setPaths] = useState<ModelLocations>()
  const [usage, setUsage] = useState<StorageUsage>()
  const [working, setWorking] = useState('')
  const [picking, setPicking] = useState(false)
  const [target, setTarget] = useState<Target>()
  const [stage, setStage] = useState<keyof typeof stages>()
  const [error, warn] = useState('')
  const [retained, setRetained] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  function refresh() {
    void desktop!.storageUsage().then(setUsage, (e) => warn(messageOf(e)))
  }
  async function manage(id: string) {
    warn('')
    setWorking(id)
    try {
      if (id === 'cache') await desktop!.clearOldCache()
      else await desktop!.reinstallEngine(id)
    } catch (e) {
      warn(messageOf(e))
    } finally {
      setWorking('')
      refresh()
    }
  }
  useEffect(() => {
    if (!transferring) refresh()
  }, [transferring])
  useEffect(() => {
    void desktop!.modelLocations().then(setPaths, (e) => warn(messageOf(e)))
  }, [])
  useLayoutEffect(() => {
    const node = dialog.current
    if (!node) return
    node.showModal()
    return () => node.close()
  }, [target])

  async function pick(kind: Kind) {
    setPicking(true)
    warn('')
    setRetained(false)
    try {
      const path = await desktop!.modelPickLocation(kind)
      if (path && path !== paths?.[kind]) setTarget({ kind, path })
    } catch (e) {
      warn(messageOf(e))
    } finally {
      setPicking(false)
    }
  }
  async function apply(migrate: boolean) {
    if (!target || stage) return
    const { kind } = target
    setStage(migrate ? 'move' : 'check')
    try {
      await withIdleVision(kind === 'models', async () => {
        const next = await desktop!.modelChangeLocation(kind, migrate)
        setPaths(next)
        refresh()
        setRetained(!!next.retained)
        if (next.refreshFailed) warn('读取模型目录失败，请检查本机存储空间和权限。')
        if (next[kind] === paths?.[kind]) return
        setStage('refresh')
        if (kind === 'models') await refreshModels()
        else await desktop!.generation.models('status')
      })
    } catch (e) {
      warn(messageOf(e))
    } finally {
      setTarget(undefined)
      setStage(undefined)
    }
  }
  async function cancel() {
    if (stage === 'refresh' || stage === 'cancel') return
    if (stage) setStage('cancel')
    else setTarget(undefined)
    try {
      await desktop!.modelCancelLocation()
    } catch (e) {
      warn(messageOf(e))
      setStage((current) => current === 'cancel' ? stage : current)
    }
  }
  return (
    <section className="is-model-folders" aria-label={tr('存储管理')}>
      <h4><HardDrive size={16} />{tr('存储管理')}</h4>
      <div className="is-folder-grid">
        {(['models', 'diffusion'] as const).map((kind) => (
          <div key={kind}>
            <span>{tr(names[kind])}</span>
            <span title={paths?.[kind]}>{paths?.[kind]}</span>
            <span className="is-size">{usage ? weightSize(usage[kind]) : '…'}</span>
            <button
              disabled={!paths || picking || !!working}
              onClick={() => void pick(kind)}
              aria-label={tr('更改{0}存储位置', tr(names[kind]))}
            >
              <FolderOpen size={14} />{tr('更改')}
            </button>
          </div>
        ))}
        {usage?.engines.map(({ id, name, path, bytes }) => (
          <div key={id}>
            <span>{tr('旧生成引擎')}</span>
            <span title={path}>{name} · {path}</span>
            <span className="is-size">≈ {weightSize(bytes)}</span>
            {working === id ? (
              <button onClick={() => void desktop!.generation.models('cancel')}>
                <LoaderCircle className="mc-spin" size={14} />{tr('取消')}
              </button>
            ) : (
              <button disabled={!!working || picking} onClick={() => void manage(id)}>{tr('重新安装')}</button>
            )}
          </div>
        ))}
        {!!usage?.cache && (
          <div>
            <span>{tr('旧缓存')}</span>
            <span title={usage.profile}>{usage.profile}</span>
            <span className="is-size">{weightSize(usage.cache)}</span>
            <button disabled={!!working || picking} onClick={() => void manage('cache')}>{tr('清理')}</button>
          </div>
        )}
      </div>
      {retained && <p role="status">{tr('部分旧文件未能移除，已保留在原位置。')}</p>}
      {error && <p role="alert">{tr(error)}</p>}
      {target && (
        <dialog
          className="popup is-model-migration"
          aria-label={tr(question)}
          aria-describedby="migration-target migration-note"
          ref={dialog}
          onCancel={(event) => {
            event.preventDefault()
            event.stopPropagation()
            void cancel()
          }}
        >
          <h3>{tr(question)}</h3>
          <div id="migration-target">
            <FolderOpen size={17} />
            <b>{tr(names[target.kind])}</b>
            <span>{target.path}</span>
          </div>
          <div className="is-migration-actions">
            {stage && (
              <span role="status"><LoaderCircle className="mc-spin" size={15} />{tr(stages[stage])}</span>
            )}
            <button disabled={stage === 'cancel' || stage === 'refresh'} onClick={() => void cancel()}>
              {tr('取消')}
            </button>
            {!stage && (
              <>
                <button onClick={() => void apply(false)}>{tr('不迁移')}</button>
                <button className="primary" onClick={() => void apply(true)}>{tr('迁移模型')}</button>
              </>
            )}
          </div>
          <small id="migration-note">{tr('不迁移时，缺失的模型需要重新下载。')}</small>
        </dialog>
      )}
    </section>
  )
}
