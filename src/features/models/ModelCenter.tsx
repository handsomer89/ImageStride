import { tr, locale } from '../../i18n/index'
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
import QuickDownload, { bytes } from './QuickDownload'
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
export { bytes } from './QuickDownload'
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
    ? tr('正在读取模型库')
    : pending
      ? tr('正在准备 {0} 个模型', pending)
      : tr('已安装 {0} / {1}', ready, library.catalog.length)
  return (
    <button
      title={tr('下载本地模型、选择算法或配置生成模型')}
      aria-label={tr('模型与算法')}
      aria-haspopup="dialog"
      onClick={() => open()}
    >
      {pending ? <LoaderCircle className="mc-spin" size={18} /> : <Box size={18} />}
      <span>
        <b>{tr('模型与算法')}</b>
        <small>{library.error ? tr('检查模型库') : status}</small>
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
      <span>{pending ? tr('正在准备模型') : tr(title)}</span>
      <small>{lib.error ? tr('检查') : bytes(needed.reduce((n, m) => n + m.bytes, 0))}</small>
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
  const proxySuffix = ' · 系统代理'
  const source = state?.source
  const broken = state?.state === 'error' && state.broken && !state.readOnly
  const ready = installed(id),
    pending = busy(id)
  const [details, expand] = useState(false)
  const Icon = icons[id]
  const missing = selectedModels(lib.catalog, [id]).filter((m) => !installed(m.id) && !busy(m.id))
  const paired = missing.length === 2 && id.startsWith('sam-')
  const progress = Math.floor((100 * Math.min(model.bytes, state?.received || 0)) / model.bytes)
  const remove = (
    <button
      title={tr('移除{0}', tr(model.name))}
      aria-label={tr('移除{0}', tr(model.name))}
      onClick={() => manageModel(id, 'remove')}
    >
      <Trash2 size={broken ? 14 : 15} />
      {broken && tr('移除')}
    </button>
  )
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
              aria-label={tr(model.name)}
              disabled={pending || state?.readOnly}
              onChange={toggle}
            />
          )}
          <Icon size={20} />
          <span>
            <b>{tr(model.name)}</b>
            <small>{tr(model.model)}</small>
          </span>
        </label>
        <span className="mc-bytes">{bytes(model.bytes)}</span>
        <span className={'mc-state ' + state?.state}>
          {ready
            ? tr('已安装')
            : state?.state === 'error'
              ? tr(broken ? '已损坏' : '未完成')
              : state?.state === 'checking'
                ? tr('校验中')
                : state?.state === 'queued'
                  ? tr('排队中')
                  : pending
                    ? progress + '%'
                    : state?.received
                      ? tr('已暂停')
                      : tr('未安装')}
        </span>
        <div className="mc-actions">
          {pending ? (
            <button onClick={() => manageModel(id, 'cancel')}>{tr('取消')}</button>
          ) : state?.readOnly ? (
            <span>{tr('只读')}</span>
          ) : ready ? (
            remove
          ) : (
            <>
              {broken && remove}
              <button
                title={tr('导入本地文件 · {0}', model.file)}
                aria-label={tr('导入{0}', tr(model.name))}
                onClick={() => manageModel(id, 'import')}
              >
                <FolderInput size={16} />
              </button>
              <button
                className="mc-fetch"
                aria-label={tr(paired ? '下载{0}及配套组件' : '下载{0}', tr(model.name))}
                title={tr(
                  '下载{0} · {1}',
                  missing.map((m) => tr(m.name)).join(locale() === 'zh-CN' ? '、' : ', '),
                  bytes(missing.reduce((n, m) => n + m.bytes, 0)),
                )}
                onClick={() =>
                  installModels(
                    missing.map((m) => m.id),
                    proxy,
                  )
                }
              >
                {paired ? tr('下载两项') : state?.received ? tr('继续') : tr('下载')}
              </button>
            </>
          )}
          <button
            title={tr('来源与校验值')}
            aria-label={tr('{0}详情', tr(model.name))}
            aria-expanded={details}
            onClick={() => expand(!details)}
          >
            <ChevronDown size={15} />
          </button>
        </div>
      </div>
      <div className="mc-sub">
        {state?.error ? (
          <span className="mc-warn">{tr(state.error)}</span>
        ) : pending ? (
          <>
            <progress max={100} value={progress} />
            {source?.endsWith(proxySuffix)
              ? tr(source.slice(0, -proxySuffix.length)) + tr(proxySuffix)
              : tr(source) || tr('等待下载')}
          </>
        ) : (
          tr(detail)
        )}
      </div>
      {details && (
        <div className="mc-info">
          <div>
            {model.file} · {model.license}
          </div>
          <div>{model.sourcePage}</div>
          <div>{model.sources.map((source) => tr(source)).join(' → ')}</div>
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
  const [simple, setSimple] = useState(
    () =>
      suggested.length > 0 &&
      feature !== 'generation' &&
      (!lib.loaded || selectedModels(lib.catalog, suggested).some((m) => !installed(m.id))),
  )
  const [methods, setMethods] = useState(!!feature && feature !== 'generation')
  const [generation, setGeneration] = useState(feature === 'generation')
  const [hub, openHub] = useState(false)
  const [requested, select] = useState<ModelId[]>(suggested)
  const [focusId, focusOn] = useState<ModelId | undefined>(suggested[0])
  useEffect(() => {
    if (!simple && !methods && focusId && lib.loaded) {
      const target = Array.from(dialog.current?.querySelectorAll<HTMLElement>('[data-model]') ?? []).find(
        (s) => s.dataset.model === focusId,
      )
      target?.scrollIntoView({ block: 'center' })
      focusOn(undefined)
    }
  }, [simple, methods, focusId, lib.loaded])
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
          ? tr('导入 {0} 个 · 跳过已安装或进行中 {1} 个 · 失败 {2} 个', imported, skipped, failed)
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
  if (simple)
    return (
      <dialog
        ref={dialog}
        className="model-center mc-simple"
        aria-label={tr('模型中心')}
        onCancel={close}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <header>
          <Box size={19} />
          <strong>{tr('准备模型')}</strong>
          <button aria-label={tr('关闭')} onClick={close}>
            <X size={18} />
          </button>
        </header>
        <QuickDownload
          library={lib}
          ids={suggested}
          dismiss={close}
          customize={() => {
            setMethods(false)
            setSimple(false)
          }}
        />
      </dialog>
    )
  return (
    <dialog
      ref={dialog}
      className="model-center"
      aria-label={tr('模型中心')}
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header>
        {back ? (
          <button onClick={back} title={tr('返回设置')} aria-label={tr('返回设置')}>
            <ChevronLeft size={18} />
          </button>
        ) : (
          <Box size={19} />
        )}
        <strong>{tr('模型与算法')}</strong>
        <small>
          {tr('已安装')} {ready.length} / {lib.catalog.length} ·{' '}
          {bytes(ready.reduce((n, m) => n + m.bytes, 0))}
        </small>
        <button aria-label={tr('关闭')} onClick={close}>
          <X size={18} />
        </button>
      </header>
      <nav className="mc-tabs" aria-label={tr('模型管理')}>
        <button
          aria-pressed={!methods && !generation}
          onClick={() => {
            setGeneration(false)
            setMethods(false)
          }}
        >
          {tr('模型下载')}
        </button>
        <button
          aria-pressed={methods && !generation}
          onClick={() => {
            setGeneration(false)
            setMethods(true)
          }}
        >
          {tr('算法选择')}
        </button>
        <button aria-pressed={generation} onClick={() => setGeneration(true)}>
          {tr('生成模型')}
        </button>
        <span>
          {generation
            ? tr('本机推理 · 自动匹配设备')
            : methods
              ? tr(lib.automatic ? '自动选择' : '已自定义')
              : tr('照片留在本机')}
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
              title={tr('勾选当前方案缺少的模型')}
              onClick={() => selectPlan(preferenceModels(lib.preferences))}
            >
              {tr('按当前方案')}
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
                {tr(name)}
              </button>
            ))}
            <button onClick={() => openHub(true)} aria-haspopup="dialog">
              {tr('模型共享库')}
            </button>
            <button onClick={() => select([])}>{tr('清空选择')}</button>
            <button
              disabled={reading}
              title={tr('校验并导入文件夹内所有已知模型，跳过已安装项')}
              onClick={fromFolder}
            >
              <FolderInput size={14} />
              {reading ? tr('校验中…') : tr('导入文件夹')}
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
            {lib.error && <div className="mc-warn">{tr(lib.error)}</div>}
          </div>
          {(errors || proxy) && (
            <div className="mc-prefs">
              <label className="mc-warn">
                <input type="checkbox" checked={proxy} onChange={(e) => allow(e.target.checked)} />
                {tr('直连全部失败后允许系统代理')}
              </label>
            </div>
          )}
          <footer>
            <div>
              {errors ? <CircleAlert size={16} /> : <Info size={16} />}
              <span role="status">
                {tr(result) ||
                  (errors
                    ? tr('下载失败可续传，或导入与校验值相符的本地文件。')
                    : tr('优先国内直连，下载后校验。'))}
                <br />
                {tr('关闭面板不影响下载。')}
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
              {tr('下载所选')}
              {planned.length ? ' · ' + bytes(size) : ''}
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
