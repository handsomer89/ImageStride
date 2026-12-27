import { useEffect, useState } from 'react'
import {
  Box,
  Check,
  ChevronDown,
  CircleAlert,
  Cpu,
  Download,
  FolderOpen,
  RotateCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import type {
  ComponentId,
  EngineAction,
  EngineDevice,
  EngineOption,
  GenerationAction,
  GenerationState,
  RemovalAction,
  Variant,
  Weight,
} from '../../platform/generation'
import { desktop } from '../../platform/desktop'
import './generation-models.css'

export const weightSize = (n: number) =>
  n >= 1073741824
    ? (n / 1073741824).toFixed(2) + ' GiB'
    : n >= 1048576
      ? (n / 1048576).toFixed(1) + ' MiB'
      : n >= 1024
        ? (n / 1024).toFixed(1) + ' KiB'
        : n + ' B'
export const requiredFiles = (s: GenerationState, v: Variant) =>
  s.files.filter((f) => [v, v === 'turbo4' ? 'text4' : 'text', 'vae'].includes(f.id))
export function engineBlockReason(s: GenerationState, variant: Variant) {
  const target = s.engine.options.find((item) => item.device === s.engine.device)
  if (target?.disabled) return target.reason || '此设备无法运行千问模型'
  if (!s.runtime) return '请先安装生成引擎'
  if (!target?.checked) return '请先检查引擎兼容性'
  if (target.limited?.includes(variant)) return '系统内存不足以加载所选模型'
  if (variant === 'turbo4' ? !target.int4 : !target.int8) return target.reason || '当前设备不支持此量化方案'
  return ''
}
export const readyToCheck = (s: GenerationState, v: Variant) => {
  const files = requiredFiles(s, v)
  return (
    !engineBlockReason(s, v) &&
    files.length === 3 &&
    files.every((f) => f.state === 'ready' || f.state === 'available')
  )
}
export const messageOf = (error: unknown) =>
  error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    : '本机处理失败'
export const licenseWarning = '千问 2.1 公开许可仅限非商业研究和评估。商业使用需向千问另行取得授权。'
export function useGeneration() {
  const [state, update] = useState<GenerationState>()
  const [error, warn] = useState('')
  useEffect(() => {
    let live = true
    const off = desktop!.generation.onState((data) => {
      if (live) update(data)
    })
    desktop!.generation
      .models('status')
      .then((v) => {
        if (live) update(v)
      })
      .catch((e) => {
        if (live) warn(messageOf(e))
      })
    return () => {
      live = false
      off()
    }
  }, [])
  return { state, update, error, warn }
}

const variants = [
  { key: 'turbo', label: 'Turbo · INT8', hint: '固定 8 步 · 快速试修' },
  { key: 'turbo4', label: 'Turbo · INT4', hint: '实验 · 固定 8 步' },
  { key: 'standard', label: '标准 · INT8', hint: '默认 25 步 · 可调采样' },
] as const
const names = {
  missing: '未安装',
  available: '可校验',
  checking: '校验中',
  downloading: '下载中',
  ready: '可用',
  error: '未通过',
}
const devices = { nvidia: 'NVIDIA · CUDA', amd: 'AMD · ROCm', intel: 'Intel · XPU', cpu: 'CPU · 兼容模式' }
const engineStages = {
  checking: '正在校验引擎包',
  downloading: '正在下载引擎',
  extracting: '正在解压引擎',
  validating: '检查千问组件与运行库',
  probing: '检查设备与 INT8、INT4 兼容性',
  removing: '正在清理引擎文件',
}
const engineBytes = (option: EngineOption) => (option.bundled ? 0 : option.bytes - option.received)

function EnginePanel({
  state: s,
  blocked,
  manage,
  refresh,
  error,
}: {
  state: GenerationState
  blocked: boolean
  manage: (action: EngineAction, option: EngineOption) => void
  refresh: () => void
  error: string
}) {
  const [choice, select] = useState<EngineDevice>()
  const { job, options, device } = s.engine
  const selected = options.find((item) => item.device === (job?.device ?? choice ?? device))!
  const { installed, damaged, bundled, edition, name, version } = selected
  const cpu = selected.device === 'cpu'
  const need = engineBytes(selected)
  const active = installed && selected.device === s.runtime?.device && selected.checked && !selected.disabled
  const canProbe = installed && (!selected.disabled || selected.checked)
  const total = job?.stage === 'extracting' ? 100 : job?.stage === 'downloading' ? selected.bytes : 0
  const run = (action: EngineAction) => manage(action, selected)
  return (
    <section className="qgm-engine" aria-label="专用生成引擎">
      <h3>
        <Cpu size={15} />
        本地生成引擎
        {s.runtime && <span>当前设备 · {devices[s.runtime.device]}</span>}
        <button disabled={blocked} aria-label="重新检查生成环境" onClick={refresh}>
          <RotateCw size={14} />
        </button>
      </h3>
      <div className="qgm-engine-controls">
        <select
          aria-label="生成设备"
          disabled={blocked}
          value={selected.device}
          onChange={(e) => select(e.target.value as EngineDevice)}
        >
          {options.map((item) => (
            <option key={item.device} value={item.device} disabled={item.disabled && !item.installed}>
              {devices[item.device]}
              {item.disabled ? ' · 不可用' : item.installed ? ' · 已安装' : ''}
            </option>
          ))}
        </select>
        {job || selected.disabled ? null : installed ? (
          active ? (
            <span>
              <Check size={14} /> 已启用
            </span>
          ) : (
            <button className="primary" disabled={blocked} onClick={() => run('useEngine')}>
              {selected.checked ? '切换到此设备' : '检查并启用'}
            </button>
          )
        ) : damaged || selected.blocked ? null : (
          <>
            <button className="primary" disabled={blocked} onClick={() => run('installEngine')}>
              {need > 0 ? <Download size={14} /> : <ShieldCheck size={14} />}
              {need > 0 ? '安装生成引擎 · ' + weightSize(need) : '离线安装生成引擎'}
            </button>
            <button disabled={blocked} onClick={() => run('importEngine')}>
              <FolderOpen size={14} />
              导入离线包
            </button>
          </>
        )}
        {canProbe && (active || selected.disabled) && (
          <button disabled={blocked} onClick={() => run('probeEngine')}>
            重新检测
          </button>
        )}
      </div>
      {job ? (
        <div className="qgm-meter" role="status">
          {engineStages[job.stage]}
          <progress max={total || 100} value={total ? job.received : undefined} />
          {total > 0 && ((job.received / total) * 100).toFixed(1) + '%'}
          {job.source}
        </div>
      ) : selected.disabled ? (
        <p role="alert">{selected.reason || '此设备不支持千问量化。'} 请选择其他设备。</p>
      ) : selected.blocked ? (
        <p role="alert">专用目录已被占用或指向其他位置。请检查后刷新，已有文件会保留。</p>
      ) : damaged ? (
        <p role="alert">此引擎文件已改变或缺失。请移除损坏的引擎后重新安装。</p>
      ) : (
        <p>
          {installed && !selected.checked
            ? '启用前会在本机检查显卡和量化算子，不加载模型。'
            : installed
              ? '引擎已安装。准备好千问权重后可离线生成。'
              : '首次使用由 ImageStride 安装专用引擎，无需另装或启动 ComfyUI。'}
          {cpu
            ? 'CPU 使用 ' + name + ' 包中的 CPU 运行库，速度较慢。'
            : edition === 'nvidia'
              ? '需要兼容 CUDA 13 的显卡和驱动。'
              : '需显卡和驱动支持对应后端。若设备不可用，可尝试 CPU。'}
        </p>
      )}
      {!job && !installed && !selected.blocked && !selected.disabled && !damaged && (
        <p className="qgm-budget">
          {bundled ? '随附离线包' : '本次下载 ' + need.toLocaleString('zh-CN') + ' 字节'}
          {' · 安装时需预留 ' +
            weightSize(selected.unpacked + (bundled ? selected.bytes : need) + 512 * 1024 ** 2)}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <details>
        <summary>引擎来源、许可与清理</summary>
        {options
          .filter((item) => item.disabled)
          .map((item) => (
            <p key={item.device}>
              {devices[item.device]}　{item.reason || '不支持当前量化方案'}
            </p>
          ))}
        <p>Comfy-Org 官方 Windows 便携包 · ComfyUI {version} · GPL-3.0</p>
        <p>
          https://github.com/Comfy-Org/ComfyUI/releases/download/v{version}/{selected.file}
        </p>
        <p>SHA-256　{selected.sha256}</p>
        <p>包含独立 Python 和 PyTorch。仅运行内置流程，不加载第三方节点，不修改系统环境。</p>
        {s.runtime?.edition === edition && <p>安装位置　{s.runtime.root}</p>}
        <div className="qgm-clean">
          {(installed || damaged) && (
            <button disabled={blocked} onClick={() => run('removeEngine')}>
              <Trash2 size={13} /> 移除 {name} 引擎
            </button>
          )}
          {selected.downloadBytes > 0 && (
            <button disabled={blocked} onClick={() => run('clearEngine')}>
              <Trash2 size={13} /> 清理引擎下载 · {weightSize(selected.downloadBytes)}
            </button>
          )}
        </div>
      </details>
    </section>
  )
}

function FileRow({
  file: f,
  blocked,
  remove,
}: {
  file: Weight
  blocked: boolean
  remove: (action: RemovalAction, id: ComponentId) => void
}) {
  const incomplete = f.state === 'missing' || f.state === 'error'
  const staged = incomplete && f.received === f.bytes
  return (
    <div className="qgm-file">
      <details>
        <summary>
          <ChevronDown size={13} />
          {f.name}
        </summary>
        <p>{f.file}</p>
        <p>SHA-256　{f.sha256}</p>
        {f.id === 'turbo4' || f.id === 'text4' ? (
          <>
            <p>HF 镜像 → Hugging Face</p>
            <p>
              {f.id === 'turbo4'
                ? 'toxicdog/Qwen-Image-2.1-Turbo-INT4-ConvRot'
                : 'toxicdog/Qwen-Image-2.1-INT4ConvRot-ComfyUI'}
            </p>
          </>
        ) : (
          <p>魔搭 Comfy-Org → HF 镜像 → Hugging Face</p>
        )}
        {f.origin === 'external' && <p>外部文件只读，清理本机缓存不会影响原文件。</p>}
        {(f.localBytes !== undefined || f.partialBytes !== undefined) && (
          <div className="qgm-clean">
            {f.localBytes !== undefined && (
              <button disabled={blocked} onClick={() => remove('remove', f.id)}>
                <Trash2 size={13} />
                移除本机组件 · {weightSize(f.localBytes)}
              </button>
            )}
            {f.partialBytes !== undefined && (
              <button disabled={blocked} onClick={() => remove('clearPartial', f.id)}>
                <Trash2 size={13} />
                清理未完成下载 · {weightSize(f.partialBytes)}
              </button>
            )}
          </div>
        )}
      </details>
      <small>{weightSize(f.bytes)}</small>
      <small>
        {f.origin === 'external' ? f.source || '只读复用' : f.origin === 'local' ? '本地缓存' : '—'}
      </small>
      <span data-state={f.state}>
        {f.state === 'ready' && <Check size={13} />}
        {staged ? '待安装' : names[f.state]}
      </span>
      {(f.state === 'checking' || f.state === 'downloading' || (incomplete && !!f.received)) && (
        <div className="qgm-meter">
          <progress max={f.bytes} value={f.received} />
          {((f.received / f.bytes) * 100).toFixed(1)}% {f.source}
          {incomplete && !staged && '还需 ' + weightSize(f.bytes - f.received)}
        </div>
      )}
      {f.error && <p role="alert">{f.error}</p>}
    </div>
  )
}

export default function GenerationModels({
  initial,
  choose,
}: {
  initial?: Variant
  choose?: (v: Variant) => void
}) {
  const { state: s, update, error, warn } = useGeneration()
  const [explicit, select] = useState<Variant | undefined>(initial)
  const [useProxy, allow] = useState(false)
  const [action, pending] = useState<GenerationAction | RemovalAction | EngineAction>()
  const [engineError, reportEngine] = useState('')
  const [notice, inform] = useState('')
  if (!s) return <p className="muted-note">{error || '正在检查本机环境…'}</p>
  const variant = explicit ?? s.variant
  const reason = engineBlockReason(s, variant)
  const files = requiredFiles(s, variant)
  const size = files.reduce((n, f) => n + f.bytes, 0)
  const missing = files.filter((f) => f.state === 'missing' || f.state === 'error')
  const staged = missing.some((f) => f.received === f.bytes)
  const preflight = staged || files.some((f) => f.state === 'available')
  const approved = Object.fromEntries(missing.map((f) => [f.id, f.bytes - f.received]))
  const need = Object.values(approved).reduce((sum, bytes) => sum + bytes, 0)
  const complete = files.length === 3 && files.every((f) => f.state === 'ready')
  const blocked = !!action || s.busy || s.running
  async function manageEngine(next: EngineAction, option: EngineOption) {
    pending(next)
    warn('')
    reportEngine('')
    inform('')
    try {
      const result =
        next === 'installEngine'
          ? await desktop!.generation.models(next, option.device, useProxy, {
              edition: option.edition,
              bytes: engineBytes(option),
            })
          : await desktop!.generation.models(next, option.device)
      update(result)
      if (
        next !== 'removeEngine' &&
        next !== 'clearEngine' &&
        result.runtime &&
        explicit &&
        engineBlockReason(result, explicit) &&
        !engineBlockReason(result, result.variant)
      ) {
        select(undefined)
        inform('原量化方案不可用，已选中此设备支持的方案。下载前请确认所需文件和大小。')
      }
    } catch (e) {
      reportEngine(messageOf(e))
      await desktop!.generation.models('status').then(update, () => {})
    } finally {
      pending(undefined)
    }
  }
  async function run(next: GenerationAction, v = variant) {
    if (next !== 'cancel') pending(next)
    reportEngine('')
    warn('')
    inform('')
    try {
      const result = await desktop!.generation.models(
        next,
        v,
        useProxy,
        next === 'download' ? approved : undefined,
      )
      update(result)
    } catch (e) {
      warn(messageOf(e))
    } finally {
      if (next !== 'cancel') pending(undefined)
    }
  }
  async function remove(next: RemovalAction, id: ComponentId) {
    pending(next)
    warn('')
    inform('')
    try {
      const result = await desktop!.generation.models(next, id)
      update(result)
      const file = result.files.find((f) => f.id === id)
      const partial = next === 'clearPartial'
      if (file && (partial ? file.partialBytes : file.localBytes) === undefined)
        inform(file.name + (partial ? ' 的未完成下载已清理' : ' 的本机组件已移除'))
    } catch (e) {
      warn(messageOf(e))
    } finally {
      pending(undefined)
    }
  }
  return (
    <section className="qgm" aria-label="本地生成设置">
      <div className="qgm-inside">
        <EnginePanel
          state={s}
          blocked={blocked}
          refresh={() => run('status')}
          manage={manageEngine}
          error={engineError}
        />
        <h3>
          <Box size={15} />
          千问图像 2.1
          <button disabled={blocked} onClick={() => run('library')}>
            <FolderOpen size={14} />
            复用已有模型库
          </button>
        </h3>
        <div className="qgm-variants">
          {variants.map(({ key, label, hint }) => (
            <button
              key={key}
              disabled={blocked || (!!s.runtime && !!engineBlockReason(s, key))}
              title={s.runtime ? engineBlockReason(s, key) || undefined : undefined}
              aria-pressed={key === variant}
              onClick={() => {
                select(key)
                inform('')
                warn('')
              }}
            >
              <strong>
                {label}
                {s.variant === key && <em>默认</em>}
              </strong>
              <span>{hint}</span>
            </button>
          ))}
        </div>
        {reason && s.runtime && <p className="qgm-budget">{reason}</p>}
        {variant === 'turbo4' && (
          <div className="qgm-int4">
            <p>
              <strong>社区量化 · 实验</strong>
              需要设备和运行库支持 ConvRot W4A4 量化。建议先用较小画幅和节省显存模式试修。
              当前设备无法运行时，可切回 Turbo INT8。选择后不会自动下载。
            </p>
            <div className="qgm-extra">
              <button
                disabled={blocked}
                title="只读复用 INT4 主模型和编码器，保留现有模型库与 VAE"
                onClick={() => run('int4Folder')}
              >
                <FolderOpen size={14} />
                {s.int4Folder ? '更换 INT4 文件夹' : '关联 INT4 文件夹'}
              </button>
              {s.int4Folder ? (
                <>
                  <span title={s.int4Folder}>只读　{s.int4Folder}</span>
                  <button
                    disabled={blocked}
                    title="仅解除补充文件夹关联，保留主模型库和所有文件"
                    onClick={() => run('detachInt4')}
                  >
                    解除 INT4 关联
                  </button>
                </>
              ) : (
                <span>支持同一文件夹或 ComfyUI 子目录，保留原模型库。</span>
              )}
            </div>
          </div>
        )}
        {s.external && (
          <div className="qgm-path">
            <span title={s.external}>主模型库 · 只读　{s.external}</span>
            <button
              disabled={blocked}
              title="解除主模型库关联，保留 INT4 补充文件夹和所有文件"
              onClick={() => run('disconnect')}
            >
              取消关联
            </button>
          </div>
        )}
        {!!error && <p role="alert">{error}</p>}
        {!!notice && <p role="status">{notice}</p>}
        {files.map((f) => (
          <FileRow file={f} key={f.id} blocked={blocked} remove={remove} />
        ))}
        <p>
          权重占用磁盘 {weightSize(size)}，显存需求随画幅变化。
          {variant === 'turbo4'
            ? '主模型和编码器可单独关联，复用已有的 BF16 VAE。'
            : '两种 INT8 方案共用编码器和 BF16 VAE。'}
          优先国内直连，断点续传后校验 SHA-256。
        </p>
        {!s.busy && missing.length > 0 && (
          <p className="qgm-budget" role="status">
            {preflight
              ? '先在本机校验已有文件，完成后再确认需下载的大小。校验不会联网。'
              : '本次需下载 ' + need.toLocaleString('zh-CN') + ' 字节。若需增加下载量，会先暂停并再次确认。'}
          </p>
        )}
        <label>
          <input
            type="checkbox"
            disabled={blocked}
            checked={useProxy}
            onChange={(e) => allow(e.target.checked)}
          />
          引擎和模型直连失败后允许重试系统代理
        </label>
        <div className="qgm-license">
          <CircleAlert size={16} />
          <span>
            {licenseWarning}{' '}
            <details>
              <summary>查看许可与来源</summary>
              <p>Qwen Research License · 授权咨询 model-business@notice.qwencloud.com</p>
              <p>
                https://huggingface.co/Qwen/Qwen-Image-2.1{variant === 'standard' ? '' : '-Turbo'}
                /blob/main/LICENSE
              </p>
              <p>上游许可原文位于程序 resources/licenses/qwen-image 目录。商用授权需自行核对。</p>
            </details>
          </span>
        </div>
      </div>
      <div className="qgm-bottom">
        {variant !== s.variant ? (
          <button disabled={blocked || (!!s.runtime && !!reason)} onClick={() => run('prefer')}>
            设为默认
          </button>
        ) : (
          <span>当前默认方案</span>
        )}
        {action === 'remove' || action === 'clearPartial' ? (
          <span>正在处理本机缓存…</span>
        ) : s.busy ? (
          <button disabled={!s.canCancel} onClick={() => run('cancel')}>
            取消任务
          </button>
        ) : (
          <>
            <button
              className={preflight && missing.length ? 'primary' : undefined}
              disabled={blocked}
              onClick={() => run('verify')}
            >
              <ShieldCheck size={14} />
              {staged ? '校验并完成安装' : complete ? '已通过校验' : '校验已有文件'}
            </button>
            {!preflight && need > 0 && (
              <button
                className="primary"
                title={reason || undefined}
                disabled={blocked || !!reason}
                onClick={() => run('download')}
              >
                <Download size={14} />
                下载缺少的 {weightSize(need)}
              </button>
            )}
            {choose && readyToCheck(s, variant) && (
              <button className="primary" disabled={blocked} onClick={() => choose(variant)}>
                使用此方案
              </button>
            )}
          </>
        )}
      </div>
    </section>
  )
}
