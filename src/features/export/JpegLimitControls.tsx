import { proofBitmap } from '../../engine/precision/display'
import { tr } from '../../i18n/index'
import { useEffect, useRef, useState } from 'react'
import type { EncodedPhoto } from './encodeOutput'
import type { JpegLimit } from './jpegLimit'

export type LimitInput = { enabled: boolean; value: string; unit: JpegLimit['unit'] }
type Props = {
  input: LimitInput
  change: (input: LimitInput) => void
  invalid: boolean
  disabled: boolean
  tested: boolean
  intensive: boolean
  preview: () => void
}

export default function JpegLimitControls({
  input,
  change,
  invalid,
  disabled,
  tested,
  intensive,
  preview,
}: Props) {
  return (
    <div className="ex-jpeg">
      <label>
        <input
          type="checkbox"
          checked={input.enabled}
          onChange={(e) => change({ ...input, enabled: e.target.checked })}
        />
        {tr('限制文件大小')}
      </label>
      {input.enabled && (
        <>
          <div className="ex-field">
            <span>{tr('每张上限')}</span>
            <div className="ex-target">
              <input
                type="number"
                aria-label={tr('每张文件上限')}
                aria-invalid={invalid}
                min={0}
                step="any"
                value={input.value}
                onChange={(e) => change({ ...input, value: e.target.value })}
              />
              <select
                aria-label={tr('文件大小单位')}
                value={input.unit}
                onChange={(e) => change({ ...input, unit: e.target.value as JpegLimit['unit'] })}
              >
                <option value="KiB">KiB</option>
                <option value="MiB">MiB</option>
              </select>
              <button
                type="button"
                className={intensive && !tested ? 'is-intensive' : undefined}
                onClick={preview}
                disabled={disabled || tested}
              >
                {tested ? tr('已试算') : tr('试算本张')}
              </button>
            </div>
          </div>
          <small>{tr('按所选尺寸尽量保留画质，超限时跳过并提示。')}</small>
        </>
      )}
    </div>
  )
}

// Decode only a thumbnail of the actual file. The proof replaces the initial
// catalog thumbnail only after the browser successfully decodes the bytes.
export function EncodedThumbnail({ file }: { file: EncodedPhoto }) {
  const png = file.blob.type === 'image/png'
  const [failed, setFailed] = useState(false)
  const ref = useRef<HTMLCanvasElement>(null)
  const scale = Math.min(1, 640 / Math.max(file.width, file.height))
  const width = Math.max(1, Math.round(file.width * scale))
  const height = Math.max(1, Math.round(file.height * scale))
  useEffect(() => {
    const canvas = ref.current!
    const controller = new AbortController()
    let live = true
    setFailed(false)
    canvas.hidden = true
    proofBitmap(file, controller.signal, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' })
      .then((image) => {
        try {
          if (live) {
            canvas.getContext('2d')!.drawImage(image, 0, 0)
            canvas.hidden = false
          }
        } finally {
          image.close()
        }
      })
      .catch(() => {
        if (live) setFailed(true)
      })
    return () => {
      live = false
      controller.abort()
    }
  }, [file, width, height])
  return (
    <>
      <canvas
        ref={ref}
        className={png ? 'ex-png-thumbnail' : 'ex-jpeg-thumbnail'}
        width={width}
        height={height}
        aria-label={tr(file.blob.type === 'image/tiff' ? 'TIFF 成片预览'
          : png ? 'PNG 成片预览' : file.quality ? 'JPEG 试算预览' : 'JPEG 成片预览')}
      />
      {failed && (
        <small role="alert" className="ex-look-thumb">
          {tr('预览读取失败，当前为缩略图')}
        </small>
      )}
    </>
  )
}
