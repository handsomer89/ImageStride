import previews from '../../assets/presetPreviews.json' with { type: 'json' }
import { locale, tr, translate } from '../../i18n/index'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ImagePlus,
  Archive,
  DatabaseBackup,
  DatabaseZap,
  Ellipsis,
  FileSearch,
  FolderSearch,
  ListMinus,
  HardDrive,
  Trash2,
  Search,
  Settings2,
  Images,
  Keyboard,
  FolderOpen,
  FolderInput,
  RotateCcw,
  Pencil,
  Check,
  ChevronLeft,
  Clock3,
  Plus,
  ArrowDownWideNarrow,
  ListFilter,
} from 'lucide-react'
import { modified, type Library, type Photo } from '../../core/model'
import type { Panel } from '../editor/Adjust'
import { generationSearch } from '../generation/shortcuts'
import { Thumbnail } from './Thumbnail'
import {
  findProjects,
  hasState,
  projectOrders,
  projectRow,
  projectsInView,
  projectStates,
  recentProjects,
  visitsKey,
  type HomeOrder,
  type HomeState,
  type HomeView,
} from './homeProjects'
import './home.css'

export type ProjectAction = 'example' | 'open' | 'directory' | 'migrate' | 'copies' | 'release' | 'locate' | 'reveal' | 'backup' | 'forget'

type HomeProps = {
  fileAction?: (action: ProjectAction, id?: string) => void
  library: Library
  open: (id: string) => void
  create: (name: string) => void
  rename: (id: string, name: string) => void
  trash: (id: string, trashed: boolean) => void
  onHelp: () => void
  onSettings: () => void
  onImport?: (folder: boolean) => void
}

const pages = { local: '本地项目', recent: '最近打开', trash: '回收站' }
const headings = { local: '当前优先', recent: '最近打开', trash: '默认顺序' }
const icons = { local: HardDrive, recent: Clock3, trash: Trash2 }
function readVisits() {
  try {
    return localStorage.getItem(visitsKey)
  } catch {
    return null
  }
}

const englishOrder = new Intl.Collator('en-US', { numeric: true, sensitivity: 'base' })
export function projectTitle(project: { id: string; name: string }) {
  return project.id === 'demo' && project.name === '夏日原野' ? tr(project.name) : project.name
}

function FileActions({ run, deleted, missing }: {
  run: (action: ProjectAction) => void
  deleted: boolean
  missing?: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  function choose(action: ProjectAction) {
    setExpanded(false)
    run(action)
  }
  return (
    <span
      className="project-file-actions"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setExpanded(false)
      }}
      onKeyDown={(e) => {
        if (expanded && e.key === 'Escape') {
          e.stopPropagation()
          setExpanded(false)
          trigger.current?.focus()
        }
      }}
    >
      <button
        title={tr('项目文件操作')}
        aria-label={tr('项目文件操作')}
        aria-expanded={expanded}
        ref={trigger}
        onClick={() => setExpanded(!expanded)}
      >
        <Ellipsis size={16} />
      </button>
      {expanded && (
        <span className="project-file-menu" role="group" aria-label={tr('项目文件操作')}>
          <button onClick={() => choose('reveal')} disabled={missing}>
            <FolderOpen size={14} />{tr('显示项目位置')}
          </button>
          <button onClick={() => choose('backup')} disabled={missing}>
            <Archive size={14} />{tr('备份项目')}
          </button>
          <button onClick={() => choose('locate')}>
            <FileSearch size={14} />{tr('定位项目文件')}
          </button>
          {deleted && (
            <button onClick={() => choose('forget')}>
              <ListMinus size={14} />{tr('移出列表')}
            </button>
          )}
        </span>
      )}
    </span>
  )
}

export function ProjectHome({ library, open, create, trash, rename, onHelp, onSettings, onImport, fileAction }: HomeProps) {
  const files = library.projectFiles
  const manage = files && !files.legacy ? fileAction : undefined
  const [view, setView] = useState<HomeView>('local')
  const [state, filter] = useState<HomeState>('all')
  const [order, sort] = useState<HomeOrder>('default')
  const [query, setQuery] = useState('')
  const [name, setName] = useState('')
  const [editing, setEditing] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const projectName = useRef<HTMLInputElement>(null)
  const pendingFocus = useRef(false)
  const active = library.projects.find((p) => p.id === library.active)
  const deleted = view === 'trash'
  const [visits] = useState(readVisits)
  const recent = useMemo(() => recentProjects(library, visits), [library, visits])
  const summaries = useMemo(() => library.projects.map(projectRow), [library.projects])
  const available = useMemo(() => projectsInView(summaries, view, recent), [summaries, view, recent])
  const states = (Object.keys(projectStates) as HomeState[]).filter((key) => {
    if (key === 'all' || key === state) return true
    return available.some((row) => hasState(row, key)) && available.some((row) => !hasState(row, key))
  })
  const items = findProjects(available, query, state, order, projectTitle, locale() === 'en-US' ? englishOrder : undefined)

  const example = manage && !files?.temporary && view === 'local' && !query.trim() && state === 'all' &&
    !library.projects.some(p => p.id === 'demo')
  function resetSearch() {
    setQuery('')
    filter('all')
  }
  function navigate(next: HomeView) {
    setEditing('')
    setView(next)
    sort('default')
    resetSearch()
  }
  useEffect(() => {
    try {
      localStorage.setItem(visitsKey, JSON.stringify(recent))
    } catch {
      // The current project remains available even without visit history.
    }
  }, [recent])
  useLayoutEffect(() => {
    if (pendingFocus.current && projectName.current) {
      projectName.current.focus()
      projectName.current.select()
      pendingFocus.current = false
    }
  }, [view])
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (
        !(e.ctrlKey || e.metaKey) ||
        e.defaultPrevented ||
        e.altKey ||
        e.isComposing ||
        document.querySelector('dialog[open]')
      )
        return
      const key = e.key.toLowerCase()
      if (key === 'f' && !e.shiftKey) {
        e.preventDefault()
        search.current?.focus()
        search.current?.select()
      } else if (key === 'n' && !e.shiftKey) {
        e.preventDefault()
        if (fileAction) {
          if (!e.repeat) create('')
        } else if (projectName.current) {
          projectName.current.focus()
          projectName.current.select()
        } else {
          pendingFocus.current = true
          navigate('local')
        }
      } else if (key === 'o' && onImport) {
        e.preventDefault()
        if (!e.repeat) onImport(e.shiftKey)
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [create, fileAction, onImport])
  return (
    <div className="project-home">
      <div className="home-top">
        <div className="brand">
          <svg viewBox="0 0 32 28" width="29" height="26" aria-hidden="true">
            <path fill="currentColor" d="M1 24 13 4h8L9 24zm12 0L25 4h7L20 24z" />
          </svg>
          <strong>ImageStride</strong>
        </div>
        {active && <button aria-label={tr('返回修图')} onClick={() => open(library.active)}>
          <ChevronLeft size={16} />
          {tr('返回修图')}
          <span title={projectTitle(active)}>{projectTitle(active)}</span>
        </button>}
      </div>
      <nav aria-label={tr('项目导航')}>
        {(Object.keys(pages) as HomeView[]).map((key) => {
          const Icon = icons[key]
          return (
            <button
              key={key}
              className={view === key ? 'active' : ''}
              aria-pressed={view === key}
              title={key === 'recent' ? tr('仅列出本机有打开记录的项目') : tr(pages[key])}
              onClick={() => navigate(key)}
            >
              <Icon size={17} />
              {tr(pages[key])}
            </button>
          )
        })}
        {fileAction && (
          <button onClick={() => fileAction('open')}>
            <FolderOpen size={17} />
            {tr('打开项目文件')}
          </button>
        )}
        {fileAction && files?.legacy && (
          <>
            <button title={files.directory} onClick={() => fileAction('directory')}>
              <FolderSearch size={17} />
              {tr('默认项目目录')}
            </button>
            <button onClick={() => fileAction('migrate')}>
              <DatabaseBackup size={17} />
              {tr('迁移旧项目')}
            </button>
          </>
        )}
        {manage && files?.migrationCopies && (
          <button onClick={() => manage('copies')}>
            <DatabaseBackup size={17} />
            {tr('旧迁移副本')}
          </button>
        )}
        {manage && files?.archive && (
          <button onClick={() => manage('release')}>
            <DatabaseZap size={17} />
            {tr('释放旧库空间')}
          </button>
        )}
        {files?.standby && (
          <button onClick={onSettings}>
            <Settings2 size={17} />
            {tr('设置')}
          </button>
        )}
        <button onClick={onHelp}>
          <Keyboard size={17} />
          {tr('帮助')}
        </button>
      </nav>
      <section className="home-shelf">
        <div className="shelf-heading">
          <h1>{tr(pages[view])}</h1>
          <div className="home-filters">
            <label className="home-search">
              <Search size={15} />
              <input
                ref={search}
                type="search"
                aria-label={tr('搜索项目')}
                aria-keyshortcuts="Control+F"
                placeholder={tr('搜索项目')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    e.stopPropagation()
                    if (query || state !== 'all') resetSearch()
                    else open(library.active)
                  }
                  if (e.key === 'Enter' && !deleted && items.length === 1) {
                    e.preventDefault()
                    e.stopPropagation()
                    open(items[0].project.id)
                  }
                }}
              />
              {query.trim() && <small role="status">{tr('{0} 个项目', items.length)}</small>}
            </label>
            {states.length > 1 && (
              <label className="home-picker" data-filtered={state !== 'all'}>
                <ListFilter size={14} />
                <select
                  value={state}
                  aria-label={tr('项目状态')}
                  onChange={(e) => filter(e.target.value as HomeState)}
                >
                  {states.map((key) => (
                    <option key={key} value={key}>
                      {tr(projectStates[key])}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {(available.length > 1 || order !== 'default') && (
              <label className="home-picker">
                <ArrowDownWideNarrow size={14} />
                <select
                  value={order}
                  aria-label={tr('项目排序')}
                  onChange={(e) => sort(e.target.value as HomeOrder)}
                >
                  {Object.entries(projectOrders).map(([key, label]) => (
                    <option key={key} value={key}>
                      {key === 'default' ? tr(headings[view]) : tr(label)}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        </div>
        {!deleted && (
          <div className="home-actions">
            {onImport && (
              <div className="home-import">
                <button
                  type="button"
                  className="primary"
                  title={tr('从照片新建项目')}
                  aria-label={tr('照片导入')}
                  aria-keyshortcuts="Control+O"
                  onClick={() => onImport(false)}
                >
                  <ImagePlus size={18} />
                  {tr('照片导入')}
                </button>
                <button
                  type="button"
                  title={tr('从文件夹新建项目')}
                  aria-label={tr('文件夹导入')}
                  aria-keyshortcuts="Control+Shift+O"
                  onClick={() => onImport(true)}
                >
                  <FolderInput size={18} />
                  {tr('文件夹导入')}
                </button>
              </div>
            )}
            {fileAction ? (
              <button
                aria-keyshortcuts="Control+N"
                title={tr('先创建一个空项目')}
                onClick={() => create('')}
              >
                <Plus size={16} />
                {tr('新建项目')}
              </button>
            ) : (
              <form
                className="new-project"
                onSubmit={(e) => {
                  e.preventDefault()
                  create(name.trim() || tr('新项目') + ' ' + (library.projects.length + 1))
                }}
              >
                <input
                  ref={projectName}
                  aria-label={tr('新项目名称')}
                  aria-keyshortcuts="Control+N"
                  maxLength={36}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={tr('新项目名称')}
                />
                <button className={onImport ? '' : 'primary'} title={tr('先创建一个空项目')}>
                  <Plus size={15} />
                  {tr('新建项目')}
                </button>
              </form>
            )}
          </div>
        )}
        <div className="project-grid">
          {items.map(({ project: p, count, edited, exported }) => {
            const cover = p.photos.find((f) => f.id === p.current) ?? p.photos[0]
            return (
              <article key={p.id} data-current={p.id === library.active}>
                <button
                  className="cover"
                  aria-label={tr('打开项目「{0}」', projectTitle(p))}
                  disabled={deleted}
                  onClick={() => p.summary?.missing && manage ? manage('locate', p.id) : open(p.id)}
                >
                  {p.summary?.missing ? (
                    <FileSearch size={40} />
                  ) : p.summary?.cover ? (
                    <Thumbnail thumb={p.summary.cover} edit={null} gallery />
                  ) : cover ? (
                    <Thumbnail thumb={cover.thumb} edit={modified(cover.edit) ? cover.edit : null} gallery />
                  ) : (
                    <FolderOpen size={40} />
                  )}
                  <span>
                    {p.id === library.active && tr('当前项目 · ')}
                    {tr('{0} 张', count)}
                  </span>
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
                        aria-label={tr('项目新名称')}
                        defaultValue={p.name}
                        maxLength={manage ? 80 : 36}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') setEditing('')
                        }}
                      />
                      <button aria-label={tr('确认重命名')}>
                        <Check size={15} />
                      </button>
                    </form>
                  ) : (
                    <span className="home-project-text">
                      <b title={projectTitle(p)}>{projectTitle(p)}</b>
                      <small>
                        {p.summary?.missing
                          ? tr('项目文件缺失')
                          : p.summary?.legacy ? tr('旧库项目')
                          : !count
                            ? tr('空项目')
                            : !edited && !exported
                              ? tr('尚未修图')
                              : [
                                  edited ? tr('已修 {0} 张', edited) : '',
                                  exported ? tr('已导出 {0} 张', exported) : '',
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                      </small>
                    </span>
                  )}
                  {files?.legacy && files.standby ? null : deleted ? (
                    <button onClick={() => trash(p.id, false)}>
                      <RotateCcw size={15} />
                      {tr('恢复')}
                    </button>
                  ) : (
                    <>
                      {editing !== p.id && (
                        <button title={tr('重命名')} onClick={() => setEditing(p.id)}>
                          <Pencil size={14} />
                        </button>
                      )}
                      <button
                        title={p.id === library.active ? tr('当前项目正在使用') : tr('移至回收站')}
                        disabled={p.id === library.active}
                        onClick={() => trash(p.id, true)}
                      >
                        <Trash2 size={15} />
                      </button>
                    </>
                  )}
                  {manage && editing !== p.id && (
                    <FileActions run={(action) => manage(action, p.id)} deleted={deleted} missing={p.summary?.missing} />
                  )}
                </div>
              </article>
            )
          })}
          {example && (
            <article>
              <button className="cover" aria-label={tr('打开项目「{0}」', tr('夏日原野'))}
                onClick={() => manage('example')}>
                <img src={previews.before} loading="lazy" alt="" />
                <span>{tr('示例项目')}</span>
              </button>
              <div><span className="home-project-text"><b>{tr('夏日原野')}</b><small>{tr('{0} 张', 13)}</small></span></div>
            </article>
          )}
        </div>
        {!items.length && !example && (
          <div className="muted-note home-empty">
            <span>{files?.temporary && !library.projects.length ? tr('本机项目列表暂不可用，请直接打开项目文件')
              : deleted && !query.trim() && state === 'all' ? tr('回收站为空') : tr('没有匹配的项目')}</span>
            {(query || state !== 'all') && <button onClick={resetSearch}>{tr('清除筛选')}</button>}
          </div>
        )}
      </section>
    </div>
  )
}
const tools: Record<Panel, string> = {
  后调色: '色阶 黑场 白场 伽马 颜色分级 色轮 可选颜色 三原色校准 光线和颜色',
  调色: '细节 降噪 去噪 噪点 杂色 颜色降噪 亮度降噪 彩斑 低频彩噪 亮部细节 白衣层次 高光保护 RAW 影调 自然人像 高感人像 Camera Raw 明亮度 纹理 清晰度 去除薄雾 锐化 白平衡吸管 色温 白平衡 曝光 饱和度 对比度 黑白 高光 阴影 自动 LUT 滤镜 CUBE 色调 光线 自然饱和度 效果',
  光影: '打光 光影重塑 光影重建 人像补光 窗影 光斑 景深 镜头虚化 光源 轮廓光 闪光灯',
  人像: '跨照片人物匹配 同一人 同步同一人 液化背景修复 冻结 解冻 背景保护 肤色校正 细节匀色 面部匀色 肤色均匀 减淡泛红 减淡黄气 提亮暗部 自然匀色 红光修正 暖灯修正 肤色 磨皮 匀肤 提亮 柔肤 人脸 美化 祛痘 祛斑 去痘 去斑 瑕疵 淡斑 黑眼圈 祛油光 去油 眼袋 法令纹 抬头纹 川字纹 眼周纹 唇纹 眉色 唇色 妆容 淡纹 颈纹 双下巴 下颌轮廓 瘦手臂 肩颈 体型 体态 姿态 脸型 五官 瘦脸 瘦身 瘦腰 瘦腿 眼睛 闪光反色 红眼 青绿反光 眉眼清晰 睫毛 牙齿 鼻子 嘴巴 美型 重塑',
  曲线: 'RGB 亮度 明度 Luma 曲线',
  混色: 'HSL 色相 明度 分色',
  局部: '渐变 局部调色 蒙版 亮度范围 智能选区 头发 皮肤 服装 衣服 人物 背景 AI 画笔 发丝质感 头发光泽 身体磨皮 身体匀肤 身体提亮 手臂 手部',
  衣物: '衣物美化 衣服精修 服装 西服 上衣 下装 去皱 祛褶皱 衣领 灰尘 细毛 汗渍 西装 婚纱 提白 织物纹理 本地换色 手动涂抹 保护手持物',
  背景: '换背景 证件照 抠图 虚化 纯色 透明 PNG 去背 渐变 发丝 换底色 MODNet',
  图层: '图层属性 文字图层 图片图层 水印 字体 位置与旋转 透明度 图层顺序',
  历史: '撤销 重做',
  预设: '一键出片 批量修图 多张照片 批量应用预设 全效果 脸型五官 体型体态 身形 生态 衣物 姿态 婚宴 红幕 模板 口令 粘贴预设 导出预设 导入预设 配方 滤镜 预设包 收藏 婚礼 婚纱 写真 XMP ISLOOK ISPACK',
}
const quick = {
  layout: ['工作区布局', '工具栏 胶片条 侧栏 停靠 浮动 副屏 双屏 折叠 恢复默认布局'],
  gallery: ['图库', '选片 筛选 照片收藏'],
  exposure: ['曝光修复', '曝光不足 欠曝 过曝 逆光 提亮'],
  liquify: ['液化', '手动推拉 画笔变形'],
  guard: ['液化背景修复', '背景保护 保护背景 冻结 解冻'],
  help: ['帮助', '打开帮助文档 关于与许可 用户协议 作者 许可证 GitHub'],
  settings: ['设置', '主题色 外观 性能 设置 语言 更新'],
  device: ['硬件加速', 'GPU 加速 NVIDIA AMD Intel 独显 核显 集成显卡 显存 内存 CUDA DirectML Core ML CoreML'],
  models: ['生成模型', '千问 Qwen INT8 INT4 ComfyUI 扩散模型 下载'],
  recommended: ['常用模型', '一键下载 轻量模型 精细模型 暂不下载 续传'],
  performance: ['高级设置', '内存 释放缓存 节省资源 连续精修 均衡 立即释放'],
  export: ['导出照片', '导出设置 JPEG JPG PNG 文件大小限制 试算 命名 输出尺寸 后台导出'],
  sync: ['批量同步设置', '同步到选中照片 图片参数 配方 同步设置'],
  crop: ['裁剪', '裁切 画幅 比例 构图'],
  edit: ['指令修图', '生成工作流 服装换色 衣物去褶皱 天空换色 晚霞 参考图 isflow'],
  insert: ['添加物件', '叠加 透明图层 PNG 插入物体'],
  fill: ['AI 生成', '局部重绘 涂抹 移除杂物'],
  ...generationSearch,
  objectPicker: ['点击选物模型', 'SAM 2.1 点选物件 加选 减选 手持物保护'],
  extend: ['创意扩图', '生成 延展画面 扩展画布'],
  background: ['更换背景', 'AI 背景 AI背景 生成 影棚布景 户外婚礼'],
  draw: ['文字生图', '文生图 生成背景素材'],
  harmonize: ['多图色彩统一', '多图对色 批量调色 颜色匹配 统一色调 参考图'],
  patch: ['修补', '圈选区域 拖动选择取样位置'],
  clone: ['仿制图章', '克隆 Alt 取样 绘制'],
  remove: ['智能消除', '擦除杂物 自动取样'],
}
export function SearchTools({
  photos,
  shortcuts,
  onPanel,
  onAlgorithms,
  onFocus,
}: {
  photos: Photo[]
  shortcuts?: Partial<Record<keyof typeof quick, () => void>>
  onPanel: (p: Panel, term: string) => void
  onAlgorithms: (feature: string) => void
  onFocus: (id: string) => void
}) {
  const [query, set] = useState('')
  const term = query.trim().toLowerCase()
  const matches = (labels: readonly string[]) =>
    labels.some((key) => [key, translate('en-US', key)].some((label) => label.toLowerCase().includes(term)))
  const keywords = (panel: Panel) => {
    const words = [tools[panel]]
    if (panel === '调色') {
      words.push('暗角 颗粒')
      if (shortcuts) words.push('超清放大 超分辨率 双三次 细节增强 原有锐化')
    }
    return words
  }
  return (
    <div
      className="find-tools"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return
        const target = e.target
        const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
        const index = buttons.findIndex((b) => b === target)
        if (e.key === 'Enter' && target instanceof HTMLInputElement && term) {
          e.preventDefault()
          buttons[0]?.click()
        }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          const next = index + (e.key === 'ArrowDown' ? 1 : -1)
          if (index < 0 && e.key === 'ArrowUp') buttons.at(-1)?.focus()
          else if (next < 0 || next >= buttons.length) e.currentTarget.querySelector('input')?.focus()
          else buttons[next].focus()
        }
      }}
    >
      <input
        type="search"
        data-initial-focus
        placeholder={tr('搜索工具、参数或照片文件名')}
        value={query}
        onChange={(e) => set(e.target.value)}
      />
      <section>
        {term &&
          shortcuts &&
          (Object.keys(quick) as (keyof typeof quick)[])
            .filter((key) => {
              if (!shortcuts[key]) return false
              if (key === 'fill' && /^(ai生成|生成填充)$/.test(term)) return true
              return matches(quick[key])
            })
            .map((key) => (
              <button key={key} onClick={shortcuts[key]}>
                <b>{tr(quick[key][0])}</b>
                <small>{tr(quick[key][1])}</small>
              </button>
            ))}
        {term &&
          [
            '模型',
            '算法',
            '下载',
            'model',
            'algorithm',
            'download',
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
              <b>{tr('模型与算法')}</b>
              <small>{tr('默认方案、本图对比与下载管理')}</small>
            </button>
          )}
        {(Object.keys(tools) as Panel[])
          .filter((p) => (shortcuts || p !== '衣物') && matches([p, ...keywords(p)]))
          .map((p) => (
            <button key={p} onClick={() => onPanel(p, term)}>
              <b>{tr(p)}</b>
              <small>{keywords(p).map((key) => tr(key)).join(' ')}</small>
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
