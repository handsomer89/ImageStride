import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  Aperture,
  SunMedium,
  ContactRound,
  Box,
  Check,
  CircleAlert,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  FolderInput,
  Info,
  LoaderCircle,
  MousePointerClick,
  ScanFace,
  ScanLine,
  Shirt,
  Sparkles,
  Trash2,
  UsersRound,
  X,
} from 'lucide-react'
import { models, observeModels, installed, busy, installModels, manageModel } from '../../platform/models'
import type { ModelId, ModelInfo } from '../../platform/modelTypes'
import { desktop } from '../../platform/desktop'
import Strategies from './Strategies'
import GenerationModels from '../generation/GenerationModels'
import HubDialog from '../hub/HubDialog'
import { preferenceModels, resolveChoice } from '../../core/strategies'
import { selectedModels, toggleModel } from './downloadPlan'
import './models.css'

export function useModels() {
  return useSyncExternalStore(observeModels, models)
}
export type OpenModels = (ids?: ModelId[], feature?: string) => void
export function bytes(count: number) {
  return count < 1024 * 1024 ? Math.round(count / 1024) + ' KiB' : (count / 1048576).toFixed(1) + ' MiB'
}
const icons = {
  face: ScanFace,
  'pose-lite': ScanLine,
  'pose-heavy': ScanLine,
  segment: Shirt,
  'sam-encoder': MousePointerClick,
  'sam-decoder': MousePointerClick,
  matte: Aperture,
  biref: Aperture,
  'biref-lite': Aperture,
  abpn: Sparkles,
  smooth: Aperture,
  detail: ScanLine,
  yunet: UsersRound,
  depth: SunMedium,
  sface: ContactRound,
  denoise: Sparkles,
  drunet: Sparkles,
  'depth-full': SunMedium,
  quick: ScanLine,
}
const plans: [string, ModelId[]][] = [
  ['人像基础', ['face', 'pose-lite']],
  ['人像精修', ['face', 'pose-heavy', 'yunet', 'abpn', 'smooth']],
  ['选区与换底', ['segment', 'matte']],
  ['通用抠图', ['biref']],
  ['轻量抠图', ['biref-lite']],
  ['点击选物', ['sam-decoder']],
  ['光影与景深', ['depth', 'matte']],
]
export function ModelButton({ open }: { open: OpenModels }) {
  const library = useModels()
  const pending = library.catalog.filter((m) => busy(m.id)).length
  const ready = library.catalog.filter((m) => installed(m.id)).length
  const status = !library.loaded
    ? '正在读取模型库'
    : pending
      ? `正在准备 ${pending} 个模型`
      : `已安装 ${ready} / ${library.catalog.length}`
  return (
    <button
      title="下载本地模型、选择算法或配置生成模型"
      aria-label="模型与算法"
      aria-haspopup="dialog"
      onClick={() => open()}
    >
      {pending ? <LoaderCircle className="mc-spin" size={18} /> : <Box size={18} />}
      <span>
        <b>模型与算法</b>
        <small>{library.error ? '检查模型库' : status}</small>
      </span>
      <ChevronRight size={15} />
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
  const needed = selectedModels(lib.catalog, ids).filter((m) => !installed(m.id))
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
  const missing = selectedModels(lib.catalog, [id]).filter((m) => !installed(m.id) && !busy(m.id))
  const paired = missing.length === 2 && id.startsWith('sam-')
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
                aria-label={'下载' + model.name + (paired ? '及配套组件' : '')}
                title={
                  '下载' +
                  missing.map((m) => m.name).join('、') +
                  ' · ' +
                  bytes(missing.reduce((n, m) => n + m.bytes, 0))
                }
                onClick={() =>
                  installModels(
                    missing.map((m) => m.id),
                    proxy,
                  )
                }
              >
                {paired ? '下载两项' : state?.received ? '继续' : '下载'}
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
export default function ModelCenter({
  suggested,
  close,
  back,
  feature,
  original,
  gpu,
  photo,
}: {
  photo?: import('../../core/model').Photo
  suggested: ModelId[]
  close: () => void
  back?: () => void
  feature?: string
  original?: HTMLCanvasElement
  gpu: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const lib = useModels()
  const [methods, setMethods] = useState(!!feature && feature !== 'generation')
  const [generation, setGeneration] = useState(feature === 'generation')
  const [hub, openHub] = useState(false)
  const [requested, select] = useState<ModelId[]>(suggested)
  const [focusId, focusOn] = useState<ModelId | undefined>(suggested[0])
  useEffect(() => {
    if (!methods && focusId && lib.loaded) {
      const target = Array.from(dialog.current?.querySelectorAll<HTMLElement>('[data-model]') ?? []).find(
        (s) => s.dataset.model === focusId,
      )
      target?.scrollIntoView({ block: 'center' })
      focusOn(undefined)
    }
  }, [methods, focusId, lib.loaded])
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
  const planned = selectedModels(lib.catalog, requested).filter((m) => !installed(m.id) && !busy(m.id))
  const size = planned.reduce((n, m) => n + m.bytes, 0)
  const ready = lib.catalog.filter((m) => installed(m.id))
  const errors = lib.catalog.some((m) => lib.state[m.id]?.state === 'error')
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  function selectPlan(ids: ModelId[]) {
    select(ids)
    const rows = selectedModels(lib.catalog, ids)
    focusOn((rows.find((m) => !installed(m.id)) ?? rows[0])?.id)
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
        {back ? (
          <button onClick={back} title="返回设置" aria-label="返回设置">
            <ChevronLeft size={18} />
          </button>
        ) : (
          <Box size={19} />
        )}
        <strong>模型与算法</strong>
        <small>
          已安装 {ready.length} / {lib.catalog.length} · {bytes(ready.reduce((n, m) => n + m.bytes, 0))}
        </small>
        <button aria-label="关闭" onClick={close}>
          <X size={18} />
        </button>
      </header>
      <nav className="mc-tabs" aria-label="模型管理">
        <button
          aria-pressed={!methods && !generation}
          onClick={() => {
            setGeneration(false)
            setMethods(false)
          }}
        >
          模型下载
        </button>
        <button
          aria-pressed={methods && !generation}
          onClick={() => {
            setGeneration(false)
            setMethods(true)
          }}
        >
          算法选择
        </button>
        <button aria-pressed={generation} onClick={() => setGeneration(true)}>
          生成模型
        </button>
        <span>
          {generation
            ? '本机推理 · 自动匹配设备'
            : methods
              ? '优先画质 · 可按功能单独调整'
              : '模型按需安装 · 照片始终留在本机'}
        </span>
      </nav>
      {generation ? (
        <GenerationModels />
      ) : methods ? (
        <Strategies
          photo={photo}
          feature={feature}
          library={lib}
          original={original}
          gpu={gpu}
          pick={(ids) => {
            select(ids)
            focusOn(ids[0])
            setMethods(false)
          }}
        />
      ) : (
        <>
          <div className="mc-plans">
            <button
              title="勾选当前方案缺少的模型"
              onClick={() => selectPlan(preferenceModels(lib.preferences))}
            >
              按当前方案
            </button>
            {plans.map(([name, item]) => (
              <button
                key={name}
                onClick={() =>
                  selectPlan(
                    name === '光影与景深'
                      ? [
                          lib.preferences.depth === 'depth' ? 'depth' : 'depth-full',
                          ...resolveChoice('cutout', lib.preferences, installed).selected.requires,
                        ]
                      : item,
                  )
                }
              >
                {name}
              </button>
            ))}
            <button onClick={() => openHub(true)} aria-haspopup="dialog">
              模型共享库
            </button>
            <button onClick={() => select([])}>清空选择</button>
            <button
              disabled={reading}
              title="校验并导入文件夹内所有已知模型，跳过已安装项"
              onClick={fromFolder}
            >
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
                toggle={() => select(toggleModel(lib.catalog, requested, model.id))}
                proxy={proxy}
              />
            ))}
            {lib.error && <div className="mc-warn">{lib.error}</div>}
          </div>
          {(errors || proxy) && (
            <div className="mc-prefs">
              <label className="mc-warn">
                <input type="checkbox" checked={proxy} onChange={(e) => allow(e.target.checked)} />
                直连全部失败后允许系统代理
              </label>
            </div>
          )}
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
          {hub && (
            <HubDialog
              kind="model"
              close={() => openHub(false)}
              onModel={(id) => {
                selectPlan([id])
                setResult(installed(id) ? '本机已安装该模型。' : '已选中该模型及依赖，请核对大小后下载。')
              }}
            />
          )}
        </>
      )}
    </dialog>
  )
}
