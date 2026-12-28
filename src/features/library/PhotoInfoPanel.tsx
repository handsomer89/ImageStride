import { cameraTime, locale, tr } from '../../i18n/index'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Info, X } from 'lucide-react'
import type { Photo } from '../../core/model'
import { desktop, type PhotoInfo } from '../../platform/desktop'
import { photoInfoRows, type InfoRow } from './photoInfoRows'
import './photoInfo.css'

type Props = {
  host: HTMLElement
  photo: Photo
  context: boolean
  close: () => void
}

function displayValue(name: string, value: string) {
  if (['文件类型', '收藏', '色标', '状态'].includes(name))
    return value.split(' · ').map((part) => tr(part)).join(' · ')
  if (name === '拍摄时间' && locale() === 'en-US') return cameraTime(value)
  return value
}

function InfoRows({ rows, label }: { rows: InfoRow[]; label: string }) {
  if (!rows.length) return null
  return (
    <dl aria-label={tr(label)}>
      {rows.map(([name, value]) => (
        <div key={name}>
          <dt>{tr(name)}</dt>
          <dd>{displayValue(name, value)}</dd>
        </div>
      ))}
    </dl>
  )
}

export default function PhotoInfoPanel({ host, photo, context, close }: Props) {
  const panel = useRef<HTMLElement>(null)
  const [metadata, setMetadata] = useState<PhotoInfo>()
  const { id, sample } = photo
  useEffect(() => {
    const inspect = desktop?.photoInfo
    if (!inspect || sample !== undefined) return
    // Skip intermediate frames during rapid keyboard navigation. The IPC
    // bridge receives a catalog ID only, never a path or a remote address.
    let live = true
    const timer = window.setTimeout(async () => {
      try {
        const facts = await inspect(id)
        if (live) setMetadata(facts)
      } catch {
        // An unavailable original should not hide its local catalog entry.
      }
    }, 75)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [id, sample])

  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (
        e.key !== 'Escape' ||
        e.isComposing ||
        e.defaultPrevented ||
        !panel.current?.getClientRects().length
      )
        return
      if (document.querySelector('dialog[open], .fs-menu, .project-home, .lb-popover')) return
      if (
        e.target instanceof HTMLElement &&
        (e.target.isContentEditable || e.target.matches('input:not([type=range]), textarea, select'))
      )
        return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [close])

  const rows = photoInfoRows(photo, metadata)
  return createPortal(
    <section
      ref={panel}
      className="fs-info"
      aria-label={tr('照片信息')}
      onKeyDown={(e) => {
        if (['Tab', ' ', 'Enter'].includes(e.key)) e.stopPropagation()
      }}
    >
      <header>
        <Info size={15} />
        <strong>{tr('照片信息')}</strong>
        <button type="button" aria-label={tr('关闭照片信息')} title={tr('关闭照片信息 Esc')} onClick={close}>
          <X size={15} />
        </button>
      </header>
      <div className="fs-info-name">
        <b title={rows.name} aria-live="polite">
          {rows.name}
        </b>
        {context && <small>{tr('右键查看，当前选择未改变')}</small>}
      </div>
      <InfoRows label="文件信息" rows={rows.file} />
      <InfoRows label="相机信息" rows={rows.camera} />
      <InfoRows label="选片与编辑" rows={rows.selection} />
    </section>,
    host,
  )
}
