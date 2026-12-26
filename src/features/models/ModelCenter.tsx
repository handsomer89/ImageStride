import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  Aperture,
  Box,
  Check,
  CircleAlert,
  ChevronDown,
  Download,
  FolderInput,
  Info,
  LoaderCircle,
  ScanFace,
  ScanLine,
  Shirt,
  Sparkles,
  Trash2,
  UsersRound,
  X,
} from 'lucide-react'
import {
  models,
  observeModels,
  installed,
  busy,
  installModels,
  manageModel,
  setDetection,
} from '../../platform/models'
import type { ModelId, ModelInfo } from '../../platform/modelTypes'
import { desktop } from '../../platform/desktop'
import './models.css'

export function useModels() {
  return useSyncExternalStore(observeModels, models)
}
export type OpenModels = (ids?: ModelId[]) => void
export function bytes(count: number) {
  return count < 1024 * 1024 ? Math.round(count / 1024) + ' KiB' : (count / 1048576).toFixed(1) + ' MiB'
}
const icons = {
  face: ScanFace,
  'pose-lite': ScanLine,
  'pose-heavy': ScanLine,
  segment: Shirt,
  matte: Aperture,
  abpn: Sparkles,
  smooth: Aperture,
  detail: ScanLine,
  yunet: UsersRound,
}
const plans: [string, ModelId[]][] = [
  ['人像基础', ['face', 'pose-lite']],
  ['人像精修', ['face', 'pose-heavy', 'yunet', 'abpn', 'smooth']],
  ['选区与换底', ['segment', 'matte']],
]
export function ModelButton({ open }: { open: OpenModels }) {
  const library = useModels()
  const pending = library.catalog.filter((m) => busy(m.id)).length
  const ready = library.catalog.filter((m) => installed(m.id)).length
  return (
    <button
      className="model-button"
      title={'本地模型 · 已安装 ' + ready + ' / ' + library.catalog.length}
      aria-label="模型中心"
      onClick={() => open()}
    >
      {pending ? <LoaderCircle className="mc-spin" size={16} /> : <Box size={16} />}
      <span>模型</span>
    </button>
  )
}
export function ModelNeeded({
  ids,
  open,
  title,
  small = false,
}: {
  ids: ModelId[]
  open: OpenModels
  title: string
  small?: boolean
}) {
  const lib = useModels()
  if (!lib.loaded) return null
  const needed = lib.catalog.filter((m) => ids.includes(m.id) && !installed(m.id))
  if (!needed.length && !lib.error) return null
  const pending = needed.some((m) => busy(m.id))
  return (
    <button className={'model-needed' + (small ? ' compact' : '')} onClick={() => open(ids)}>
      {pending ? <LoaderCircle className="mc-spin" size={15} /> : <Download size={15} />}
      <span>{pending ? '正在准备模型' : title}</span>
      <small>{lib.error ? '检查' : bytes(needed.reduce((n, m) => n + m.bytes, 0))}</small>
    </button>
  )
}
function ModelRow({
  model,
  checked,
  toggle,
  proxy,
}: {
  model: ModelInfo
  checked: boolean
  toggle: () => void
  proxy: boolean
}) {
  const lib = useModels()
  const { id, detail } = model
  const state = lib.state[id]
  const ready = installed(id),
    pending = busy(id)
  const [details, expand] = useState(false)
  const Icon = icons[id]
  const progress = Math.floor((100 * Math.min(model.bytes, state?.received || 0)) / model.bytes)
  return (
    <section data-model={id} className={'mc-row' + (checked ? ' picked' : '')}>
      <div className="mc-main">
        <label>
          {ready ? (
            <Check size={16} className="mc-ok" />
          ) : (
            <input
              type="checkbox"
              checked={checked}
              aria-label={model.name}
              disabled={pending}
              onChange={toggle}
            />
          )}
          <Icon size={20} />
          <span>
            <b>{model.name}</b>
            <small>{model.model}</small>
          </span>
        </label>
        <span className="mc-bytes">{bytes(model.bytes)}</span>
        <span className={'mc-state ' + state?.state}>
          {ready
            ? '已安装'
            : state?.state === 'error'
              ? '未完成'
              : state?.state === 'checking'
                ? '校验中'
                : state?.state === 'queued'
                  ? '排队中'
                  : pending
                    ? progress + '%'
                    : state?.received
                      ? '已暂停'
                      : '未安装'}
        </span>
        <div className="mc-actions">
          {pending ? (
            <button onClick={() => manageModel(id, 'cancel')}>取消</button>
          ) : ready ? (
            <button
              title={'移除' + model.name}
              aria-label={'移除' + model.name}
              onClick={() => manageModel(id, 'remove')}
            >
              <Trash2 size={15} />
            </button>
          ) : (
            <>
              <button
                title={'导入本地文件 · ' + model.file}
                aria-label={'导入' + model.name}
                onClick={() => manageModel(id, 'import')}
              >
                <FolderInput size={16} />
              </button>
              <button
                className="mc-fetch"
                aria-label={'下载' + model.name}
                onClick={() => installModels([id], proxy)}
              >
                {state?.received ? '继续' : '下载'}
              </button>
            </>
          )}
          <button
            title="来源与校验值"
            aria-label={model.name + '详情'}
            aria-expanded={details}
            onClick={() => expand(!details)}
          >
            <ChevronDown size={15} />
          </button>
        </div>
      </div>
      <div className="mc-sub">
        {state?.error ? (
          <span className="mc-warn">{state.error}</span>
        ) : pending ? (
          <>
            <progress max={100} value={progress} />
            {state?.source || '等待下载'}
          </>
        ) : (
          detail
        )}
      </div>
      {details && (
        <div className="mc-info">
          <div>
            {model.file} · {model.license}
          </div>
          <div>{model.sourcePage}</div>
          <div>{model.sources.join(' → ')}</div>
          <code>SHA-256 {model.sha256}</code>
        </div>
      )}
    </section>
  )
}
export default function ModelCenter({ suggested, close }: { suggested: ModelId[]; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const lib = useModels()
  const [requested, select] = useState<ModelId[]>(suggested)
  const [proxy, allow] = useState(false)
  const [reading, setReading] = useState(false)
  const [result, setResult] = useState('')
  async function fromFolder() {
    if (!desktop || reading) return
    setReading(true)
    setResult('')
    try {
      const report = await desktop.modelImportFolder()
      if (!report) return
      const { imported, skipped, failed } = report
      setResult(
        imported || skipped || failed
          ? '导入 ' + imported + ' 个 · 跳过已安装或进行中 ' + skipped + ' 个 · 失败 ' + failed + ' 个'
          : '未找到清单内的文件，请检查文件名和所在目录。',
      )
    } catch {
      setResult('无法读取模型目录，请检查访问权限。')
    } finally {
      setReading(false)
    }
  }
  const ids = lib.catalog
    .filter((m) => requested.includes(m.id))
    .flatMap((m) => [...(m.requires ?? []), m.id])
  const planned = lib.catalog.filter((m) => ids.includes(m.id) && !installed(m.id) && !busy(m.id))
  const size = planned.reduce((n, m) => n + m.bytes, 0)
  const ready = lib.catalog.filter((m) => installed(m.id))
  const errors = lib.catalog.some((m) => lib.state[m.id]?.state === 'error')
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  function toggle(m: ModelInfo) {
    if (ids.includes(m.id))
      select(
        requested.filter(
          (id) => id !== m.id && !lib.catalog.find((info) => info.id === id)?.requires?.includes(m.id),
        ),
      )
    else select([...requested, m.id])
  }
  return (
    <dialog
      ref={dialog}
      className="model-center"
      aria-label="模型中心"
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header>
        <Box size={19} />
        <strong>模型中心</strong>
        <small>
          已安装 {ready.length} / {lib.catalog.length} · {bytes(ready.reduce((n, m) => n + m.bytes, 0))}
        </small>
        <button aria-label="关闭" onClick={close}>
          <X size={18} />
        </button>
      </header>
      <div className="mc-plans">
        <span>快捷选择</span>
        {plans.map(([name, item]) => (
          <button key={name} onClick={() => select(item)}>
            {name}
          </button>
        ))}
        <button onClick={() => select([])}>清空选择</button>
        <button disabled={reading} title="校验并导入文件夹内所有已知模型，跳过已安装项" onClick={fromFolder}>
          <FolderInput size={14} />
          {reading ? '校验中…' : '导入文件夹'}
        </button>
      </div>
      <div className="mc-scroll">
        {lib.catalog.map((model) => (
          <ModelRow
            key={model.id}
            model={model}
            checked={planned.includes(model)}
            toggle={() => toggle(model)}
            proxy={proxy}
          />
        ))}
        {lib.error && <div className="mc-warn">{lib.error}</div>}
      </div>
      <div className="mc-prefs">
        <label>
          姿态识别
          <select
            aria-label="姿态识别"
            value={lib.pose}
            onChange={(e) => setDetection(e.target.value as typeof lib.pose, lib.group)}
          >
            <option value="auto">自动 · 优先精细</option>
            <option value="lite" disabled={!installed('pose-lite')}>
              轻量
            </option>
            <option value="heavy" disabled={!installed('pose-heavy')}>
              精细
            </option>
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            disabled={!installed('yunet')}
            checked={lib.group && installed('yunet')}
            onChange={(e) => setDetection(lib.pose, e.target.checked)}
          />
          合照增强
        </label>
        {(errors || proxy) && (
          <label className="mc-warn">
            <input type="checkbox" checked={proxy} onChange={(e) => allow(e.target.checked)} />
            直连全部失败后允许系统代理
          </label>
        )}
      </div>
      <footer>
        <div>
          {errors ? <CircleAlert size={16} /> : <Info size={16} />}
          <span role="status">
            {result ||
              (errors
                ? '下载失败可续传，或导入与校验值相符的本地文件。'
                : '优先国内直连，下载完成后校验。推理全程在本机。')}
            <br />
            关闭此面板后下载继续，照片不会随请求发送。
          </span>
        </div>
        <button
          className="primary"
          disabled={reading || !planned.length}
          onClick={() => {
            installModels(
              planned.map((m) => m.id),
              proxy,
            )
            select([])
          }}
        >
          <Download size={15} />
          下载所选{planned.length ? ' · ' + bytes(size) : ''}
        </button>
      </footer>
    </dialog>
  )
}
