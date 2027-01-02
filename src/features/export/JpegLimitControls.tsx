import { tr } from '../../i18n/index'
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
