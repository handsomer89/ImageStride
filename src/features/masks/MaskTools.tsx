import { tr } from '../../i18n/index'
import { Brush, Eraser, Eye, EyeOff } from 'lucide-react'
import type { BrushTarget } from '../../engine/masks/brush'
import type { Overlay } from '../../engine/masks/semantic'
import type { Edit } from '../../core/model'
import type { Generate } from '../../engine/portrait/learned'
import type { OpenModels } from '../models/ModelCenter'
import './masks.css'

export type MaskControls = {
  brush: BrushTarget | null
  setBrush: (target: BrushTarget | null) => void
  overlay: Overlay
  onOverlay: (overlay: Overlay) => void
}
export type MaskProps = MaskControls & {
  edit: Edit
  base: Edit
  original: HTMLCanvasElement
  gpu: boolean
  open: OpenModels
  generate: Generate
  onChange: (edit: Edit, title?: string) => void
}
export function MaskTools({ layer, controls }: { layer: BrushTarget['layer']; controls: MaskControls }) {
  const { brush, setBrush, overlay, onOverlay } = controls
  const shown = typeof overlay === 'object' && overlay.layer === layer
  return (
    <div className="mask-tools">
      <button aria-pressed={shown} onClick={() => onOverlay(shown ? false : { layer })}>
        {shown ? <Eye size={14} /> : <EyeOff size={14} />}{tr('显示选区')}
      </button>
      {(
        [
          ['add', Brush, '添加'],
          ['remove', Eraser, '擦除'],
        ] as const
      ).map(([mode, Icon, label]) => {
        const selected = brush?.mode === mode && brush.layer === layer
        return (
          <button
            key={mode}
            aria-pressed={selected}
            title={tr('{0}选区', tr(label))}
            onClick={() => {
              setBrush(selected ? null : { layer, mode })
              if (!selected) onOverlay({ layer })
            }}
          >
            <Icon size={14} />
            {tr(label)}
          </button>
        )
      })}
    </div>
  )
}
