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
export const readyToCheck = (s: GenerationState, v: Variant) => {
  const files = requiredFiles(s, v)
  return (
    !!s.runtime && files.length === 3 && files.every((f) => f.state === 'ready' || f.state === 'available')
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
  const [action, pending] = useState<GenerationAction | RemovalAction>()
  const [notice, inform] = useState('')
  if (!s) return <p className="muted-note">{error || '正在检查本机环境…'}</p>
  const variant = explicit ?? s.variant
  const files = requiredFiles(s, variant)
  const size = files.reduce((n, f) => n + f.bytes, 0)
  const missing = files.filter((f) => f.state === 'missing' || f.state === 'error')
  const staged = missing.some((f) => f.received === f.bytes)
  const preflight = staged || files.some((f) => f.state === 'available')
  const approved = Object.fromEntries(missing.map((f) => [f.id, f.bytes - f.received]))
  const need = Object.values(approved).reduce((sum, bytes) => sum + bytes, 0)
  const complete = files.length === 3 && files.every((f) => f.state === 'ready')
  const blocked = !!action || s.busy || s.running
  async function run(next: GenerationAction, v = variant) {
    if (next !== 'cancel') pending(next)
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
        <h3>
          <Cpu size={15} />
          本地生成引擎
          <button disabled={blocked} aria-label="重新检查生成环境" onClick={() => run('status')}>
            <RotateCw size={14} />
          </button>
          <button disabled={blocked} onClick={() => run('runtime')}>
            <FolderOpen size={14} />
            选择运行环境
          </button>
        </h3>
        <p>
          {s.runtime
            ? 'ComfyUI ' + (s.runtime.version || '') + '　·　' + s.runtime.root
            : '需要支持千问 2.1 的 ComfyUI 和 CUDA 版 PyTorch。可选择已安装的 ComfyUI 文件夹或 NVIDIA 便携版根目录。'}
        </p>
        <p>使用所选环境的 Python 运行内置流程。仅选择可信安装，无需先启动 ComfyUI，不加载第三方节点。</p>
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
              disabled={blocked}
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
        {variant === 'turbo4' && (
          <div className="qgm-int4">
            <p>
              <strong>社区量化 · 实验</strong>
              需要支持 BF16 的 NVIDIA 显卡、CUDA 版 PyTorch，以及支持 ConvRot W4A4 的 ComfyUI 和
              comfy-kitchen。建议先用 768 像素和节省显存模式试修。选择后不会自动下载。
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
          直连全部失败后允许重试系统代理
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
          <button disabled={blocked} onClick={() => run('prefer')}>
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
              <button className="primary" disabled={blocked} onClick={() => run('download')}>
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
