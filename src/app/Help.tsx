import { tr } from '../i18n/index'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { BookOpen, ChevronLeft, ExternalLink, Github, X } from 'lucide-react'
import { desktop } from '../platform/desktop'
import thirdParty from '../../THIRD_PARTY_NOTICES.md?raw'
import license from '../../LICENSE?raw'
import faceLicense from '../../third_party/pico/LICENSE?raw'
import visionNotice from '../../third_party/vision-models/NOTICE.md?raw'
import runtimeNotice from '../../third_party/onnxruntime/NOTICE.md?raw'
import modelNotice from '../../third_party/mediapipe/NOTICE.md?raw'
import rawNotice from '../../desktop/raw/NOTICE.md?raw'
import generationNotice from '../../third_party/qwen-image/NOTICE.md?raw'
import generationLicense from '../../third_party/qwen-image/LICENSE?raw'
import agreement from '../../USER_AGREEMENT.txt?raw'
import './help.css'

export function Popup({
  title,
  children,
  close,
  back,
  locked = false,
}: {
  title: string
  children: ReactNode
  close: () => void
  back?: () => void
  locked?: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    // React's autoFocus runs before showModal and cannot focus a hidden
    // descendant. Give the input priority over the header's close button.
    node.querySelector<HTMLElement>('[data-initial-focus]')?.focus()
  }, [])
  return (
    <dialog
      className="popup"
      ref={dialog}
      onCancel={(event) => {
        if (locked) event.preventDefault()
        else close()
      }}
      aria-label={tr(title)}
      onClick={(e) => {
        if (!locked && e.target === dialog.current) close()
      }}
    >
      <div inert={locked}>
        <div className="modal-head">
          {back && (
            <button onClick={back} title={tr('返回设置')} aria-label={tr('返回设置')}>
              <ChevronLeft size={17} />
            </button>
          )}
          <b>{tr(title)}</b>
          <button onClick={close} aria-label={tr('关闭')}>
            <X size={17} />
          </button>
        </div>
        <div className="modal-content">{children}</div>
      </div>
    </dialog>
  )
}

const repository = 'https://github.com/handsomer89/ImageStride'
const licenses = [
  ['用户协议', agreement],
  ['CC BY-NC-SA 4.0', license],
  ...(!desktop ? [['本地人脸检测 · pico', faceLicense]] : []),
  ['第三方组件许可', thirdParty],
  ...(desktop
    ? [
        ['关键点和分区模型 · MediaPipe', modelNotice],
        ['合照、精修、抠图和超清模型', visionNotice],
        ['千问 2.1 生成模型与授权', generationNotice + '\n\n' + generationLicense],
        ['推理引擎 · ONNX Runtime', runtimeNotice],
        ['LibRaw 解码器与许可', rawNotice],
      ]
    : []),
]

export function Help() {
  const [error, report] = useState('')
  return (
    <div className="is-help">
      <a
        className="help-manual"
        href="help/index.html"
        target="_blank"
        rel="noopener noreferrer"
        onClick={(event) => {
          if (!desktop) return
          event.preventDefault()
          report('')
          desktop.openHelp().catch(() => report('无法打开本地帮助文档，请检查安装目录中的 help/index.html。'))
        }}
      >
        <BookOpen size={17} />
        {tr('打开帮助文档')}
        <ExternalLink size={14} />
      </a>
      {error && <p role="alert">{tr(error)}</p>}
      <section className="is-about" aria-label={tr('关于与许可')}>
        <h2>{tr('关于与许可')}</h2>
        <div className="help-brand">
          <svg viewBox="0 0 32 28" width="29" height="26" aria-hidden="true">
            <path fill="currentColor" d="M1 24 13 4h8L9 24zm12 0L25 4h7L20 24z" />
          </svg>
          <strong>ImageStride</strong>
          <span>{desktop ? desktop.version + ' · Windows x64' : 'Web'}</span>
        </div>
        <p>{tr('作者')}　<strong>handsomer89</strong>　{tr('·　© 2026　·　自有内容采用 CC BY-NC-SA 4.0')}</p>
        <div className="help-links">
          <a
            href={repository}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(event) => {
              if (!desktop) return
              event.preventDefault()
              report('')
              desktop.projectPage().catch(() => report('无法启动浏览器，你可以复制地址访问项目主页。'))
            }}
          >
            <Github size={14} />
            {repository}
            <ExternalLink size={12} />
          </a>
        </div>
        <Licenses />
      </section>
    </div>
  )
}

// A single reading pane keeps every notice available for selection and
// scrolling. The directory jumps to a section without collapsing any text.
function Licenses() {
  const reader = useRef<HTMLDivElement>(null)
  const [current, select] = useState(0)
  function jump(index: number) {
    const pane = reader.current!
    pane.scrollTop = (pane.children[index] as HTMLElement).offsetTop
    pane.focus({ preventScroll: true })
  }
  return (
    <div className="help-licenses">
      <nav aria-label={tr('协议和许可目录')}>
        {licenses.map(([title], index) => (
          <button
            key={title}
            aria-current={current === index ? 'location' : undefined}
            onClick={() => jump(index)}
          >
            {tr(title)}
          </button>
        ))}
      </nav>
      <div
        ref={reader}
        className="help-reader"
        role="region"
        aria-label={tr('协议和许可正文')}
        tabIndex={0}
        onScroll={({ currentTarget }) => {
          const sections = Array.from(currentTarget.children) as HTMLElement[]
          const next = sections.findIndex((part) => part.offsetTop > currentTarget.scrollTop + 1)
          select(next < 0 ? sections.length - 1 : Math.max(0, next - 1))
        }}
      >
        {licenses.map(([title, text]) => (
          <section key={title}>
            <h3>{tr(title)}</h3>
            <pre>{text}</pre>
          </section>
        ))}
      </div>
    </div>
  )
}
