import { useState } from 'react'
import {
  ImagePlus,
  HardDrive,
  Trash2,
  Search,
  Images,
  Keyboard,
  FolderOpen,
  RotateCcw,
  Pencil,
  Check,
  ChevronLeft,
} from 'lucide-react'
import type { Library, Photo } from '../../core/model'
import type { Panel } from '../editor/Adjust'
import { Thumbnail } from './Filmstrip'

type HomeProps = {
  library: Library
  open: (id: string) => void
  create: (name: string) => void
  rename: (id: string, name: string) => void
  trash: (id: string, trashed: boolean) => void
  onHelp: () => void
}
export function ProjectHome({ library, open, create, trash, rename, onHelp }: HomeProps) {
  const [deleted, setDeleted] = useState(false)
  const [query, setQuery] = useState('')
  const [name, setName] = useState('')
  const [editing, setEditing] = useState('')
  const items = library.projects
    .filter((p) => !!p.trashed === deleted && p.name.toLowerCase().includes(query.trim().toLowerCase()))
    .reverse()
  return (
    <div className="project-home">
      <div className="home-top">
        <button className="brand" onClick={() => open(library.active)}>
          <svg viewBox="0 0 32 28" width="29" height="26" aria-hidden="true">
            <path fill="currentColor" d="M1 24 13 4h8L9 24zm12 0L25 4h7L20 24z" />
          </svg>
          <strong>ImageStride</strong>
        </button>
        <button onClick={() => open(library.active)}>
          <ChevronLeft size={16} />
          返回精修
        </button>
      </div>
      <nav>
        <button className={!deleted ? 'active' : ''} onClick={() => setDeleted(false)}>
          <HardDrive size={17} />
          本地项目
        </button>
        <button className={deleted ? 'active' : ''} onClick={() => setDeleted(true)}>
          <Trash2 size={17} />
          回收站
        </button>
        <button onClick={onHelp}>
          <Keyboard size={17} />
          快捷键与帮助
        </button>
      </nav>
      <section>
        <div className="shelf-heading">
          <h1>{deleted ? '回收站' : '本地项目'}</h1>
          <label>
            <Search size={15} />
            <input
              type="search"
              placeholder="搜索项目"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        </div>
        {!deleted && (
          <form
            className="new-project"
            onSubmit={(e) => {
              e.preventDefault()
              create(name.trim() || '新项目 ' + (library.projects.length + 1))
            }}
          >
            <ImagePlus size={24} />
            <input
              maxLength={36}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="新项目名称"
            />
            <button className="primary">新建项目</button>
          </form>
        )}
        <div className="project-grid">
          {items.map((p) => {
            const cover = p.photos.find((f) => f.id === p.current) ?? p.photos[0]
            return (
              <article key={p.id}>
                <button className="cover" disabled={deleted} onClick={() => open(p.id)}>
                  {cover ? (
                    <Thumbnail thumb={cover.thumb} edit={cover.edit} gallery />
                  ) : (
                    <FolderOpen size={40} />
                  )}
                  <span>{p.photos.length} 张</span>
                </button>
                <div>
                  {editing === p.id ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault()
                        const next = String(new FormData(e.currentTarget).get('name')).trim()
                        if (next) rename(p.id, next)
                        setEditing('')
                      }}
                    >
                      <input
                        autoFocus
                        name="name"
                        defaultValue={p.name}
                        maxLength={36}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') setEditing('')
                        }}
                      />
                      <button>
                        <Check size={15} />
                      </button>
                    </form>
                  ) : (
                    <b title={p.name}>{p.name}</b>
                  )}
                  {deleted ? (
                    <button onClick={() => trash(p.id, false)}>
                      <RotateCcw size={15} />
                      恢复
                    </button>
                  ) : (
                    <>
                      {editing !== p.id && (
                        <button title="重命名" onClick={() => setEditing(p.id)}>
                          <Pencil size={14} />
                        </button>
                      )}
                      <button
                        title={p.id === library.active ? '当前项目正在使用' : '移至回收站'}
                        disabled={p.id === library.active}
                        onClick={() => trash(p.id, true)}
                      >
                        <Trash2 size={15} />
                      </button>
                    </>
                  )}
                </div>
              </article>
            )
          })}
        </div>
        {!items.length && <div className="muted-note">{deleted ? '回收站为空' : '没有匹配的项目'}</div>}
      </section>
    </div>
  )
}
const tools: Record<Panel, string> = {
  调色: '细节 降噪 去噪 噪点 杂色 颜色降噪 亮度降噪 RAW Camera Raw 明亮度 纹理 清晰度 去除薄雾 锐化 白平衡吸管 色温 白平衡 曝光 饱和度 对比度 黑白 高光 阴影 自动 LUT 滤镜 CUBE',
  光影: '打光 光影重塑 光影重建 人像补光 窗影 光斑 景深 镜头虚化 光源 轮廓光 闪光灯',
  人像: '跨照片人物匹配 同一人 同步同一人 液化背景修复 冻结 解冻 背景保护 肤色 磨皮 匀肤 提亮 柔肤 人脸 美化 祛痘 祛斑 去痘 去斑 瑕疵 淡斑 黑眼圈 脸型 五官 瘦脸 瘦身 瘦腰 瘦腿 眼睛 牙齿 鼻子 嘴巴 美型 重塑',
  曲线: 'RGB 亮度 曲线',
  混色: 'HSL 色相 明度 分色',
  局部: '渐变 局部调色 蒙版 亮度范围 智能选区 头发 皮肤 服装 衣服 人物 背景 AI 画笔',
  背景: '换背景 证件照 抠图 虚化 纯色 透明 PNG 去背 渐变 发丝 换底色 MODNet',
  质感: '超清 放大 超分辨率 双三次 细节增强 锐化 暗角 颗粒',
  历史: '撤销 重做',
  预设: '模板 配方 滤镜',
}
export function SearchTools({
  photos,
  onPanel,
  onAlgorithms,
  onFocus,
}: {
  photos: Photo[]
  onPanel: (p: Panel, term: string) => void
  onAlgorithms: (feature: string) => void
  onFocus: (id: string) => void
}) {
  const [query, set] = useState('')
  const term = query.trim().toLowerCase()
  return (
    <div className="find-tools">
      <input
        type="search"
        autoFocus
        placeholder="搜索工具、参数或照片文件名"
        value={query}
        onChange={(e) => set(e.target.value)}
      />
      <section>
        {term &&
          [
            '模型',
            '算法',
            '显存',
            '下载',
            'drunet',
            'nafnet',
            'yunet',
            'sface',
            'modnet',
            'esrgan',
            'quicksrnet',
            'depth anything',
            'mediapipe',
          ].some((k) => k.includes(term) || term.includes(k)) && (
            <button
              onClick={() =>
                onAlgorithms(
                  /nafnet|drunet/.test(term)
                    ? 'noise'
                    : /esrgan|quicksrnet/.test(term)
                      ? 'upscale'
                      : /depth/.test(term)
                        ? 'depth'
                        : term.includes('modnet')
                          ? 'cutout'
                          : term.includes('sface')
                            ? 'match'
                            : 'faces',
                )
              }
            >
              <b>模型与算法</b>
              <small>默认方案、本图对比与下载管理</small>
            </button>
          )}
        {(Object.keys(tools) as Panel[])
          .filter((p) => (p + tools[p]).toLowerCase().includes(term))
          .map((p) => (
            <button key={p} onClick={() => onPanel(p, term)}>
              <b>{p}</b>
              <small>{tools[p]}</small>
            </button>
          ))}
      </section>
      {photos
        .filter((p) => p.name.toLowerCase().includes(term))
        .slice(0, 80)
        .map((p) => (
          <button key={p.id} onClick={() => onFocus(p.id)}>
            <Images size={14} />
            {p.name}
          </button>
        ))}
    </div>
  )
}
