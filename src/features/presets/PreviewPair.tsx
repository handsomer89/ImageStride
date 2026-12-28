import { labelList, presetTitle } from './display'
import { tr } from '../../i18n/index'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronsLeftRight } from 'lucide-react'
import { presetIncludes } from '../../core/presets/capture'
import { kindLabels, type Item } from '../../core/presets/library'
import { validPreview, type PresetPreview } from '../../core/presets/preview'
import './previewPair.css'

type Props = { preview?: PresetPreview; label?: string; interactive?: boolean }

// The two previews have the same dimensions. Clip the whole fitted image so the
// same point stays under the divider, including with portrait photographs.
export function PreviewPair({ preview, label, interactive = true }: Props) {
  const [position, slide] = useState(50)
  const [broken, reject] = useState<PresetPreview>()
  const valid = useMemo(() => validPreview(preview), [preview])
  useLayoutEffect(() => slide(50), [label])
  if (!valid || !preview || broken === preview)
    return <div className="lb-preview-pair is-empty">{tr('无预览图')}</div>
  return (
    <div
      className="lb-preview-pair"
      role={interactive ? 'group' : 'img'}
      aria-label={label ? tr('{0} · 处理前后对比', label) : tr('处理前后对比')}
    >
      <div className="lb-preview-split">
        <img alt="" draggable={false} src={preview.after} onError={() => reject(preview)} />
        <img
          alt=""
          draggable={false}
          src={preview.before}
          onError={() => reject(preview)}
          style={{ clipPath: 'inset(0 ' + (100 - position) + '% 0 0)' }}
        />
        <i style={{ left: position + '%' }}>{interactive && <ChevronsLeftRight size={15} />}</i>
        {interactive && (
          <input
            type="range"
            min={0}
            max={100}
            value={position}
            aria-label={tr('前后对比')}
            aria-valuetext={tr('处理前 {0}%，处理后 {1}%', position, (100 - position))}
            onChange={(e) => slide(Number(e.target.value))}
            onDoubleClick={() => slide(50)}
          />
        )}
      </div>
      <span hidden={position < 20}>{tr('处理前')}</span>
      <span hidden={position > 80}>{tr('处理后')}</span>
    </div>
  )
}

export function PreviewHint({ anchor, item, action }: { anchor: HTMLElement; item: Item; action: string }) {
  const panel = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const tip = panel.current!
    const { innerWidth, innerHeight } = anchor.ownerDocument.defaultView!
    const row = (anchor.closest('.lb-cell') ?? anchor).getBoundingClientRect()
    const { width, height } = tip.getBoundingClientRect()
    const left = row.left > innerWidth - row.right ? row.left - width - 12 : row.right + 12
    const side = left >= 8 && left + width <= innerWidth - 8
    const top = side
      ? row.top + (row.height - height) / 2
      : row.top > innerHeight - row.bottom
        ? row.top - height - 8
        : row.bottom + 8
    tip.style.left = Math.max(8, Math.min(innerWidth - width - 8, left)) + 'px'
    tip.style.top = Math.max(8, Math.min(innerHeight - height - 8, top)) + 'px'
  }, [anchor, item])
  const { preset, kind } = item
  return createPortal(
    <div ref={panel} role="tooltip" className="lb-preview-hint">
      <div>
        <strong>{presetTitle(preset)}</strong>
        <span>{tr(kindLabels[kind])}</span>
      </div>
      <PreviewPair preview={preset.preview} label={presetTitle(preset)} interactive={false} />
      <p>{labelList(presetIncludes(preset))}</p>
      <small>{tr(action)} {tr('· 右键管理')}</small>
    </div>,
    anchor.ownerDocument.body,
  )
}
