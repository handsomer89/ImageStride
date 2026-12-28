import { tr } from '../../../i18n/index'
import {
  ArrowLeftRight,
  Check,
  Focus,
  LockKeyhole,
  LockKeyholeOpen,
  Maximize,
  RotateCcw,
  X,
} from 'lucide-react'
import { groups, original, parseDimension, special } from './aspects'
import { guides, type Guide } from './crop'
import type { CropSession } from './useCrop'
import './crop.css'

type Props = { session: CropSession; filename: string; dimensions: string; percent: number }
export default function CropControls({ session: s, filename, dimensions, percent }: Props) {
  const { aspect, invalid, canFlip } = s
  const resetFocus = (run: () => void) => {
    run()
    s.focus()
  }
  function dimension(key: 'w' | 'h') {
    const name = key === 'w' ? '宽' : '高'
    return (
      <input
        aria-label={tr('比例{0}度', tr(name))}
        aria-invalid={invalid}
        title={tr('{0}的比例值，支持三位小数', tr(name))}
        placeholder={tr(name)}
        type="text"
        inputMode="decimal"
        value={aspect[key]}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => s.change({ ...aspect, [key]: event.target.value })}
      />
    )
  }
  const lockLabel = s.locked ? '解锁比例' : '锁定比例'
  const ratioTitle = '拖动边框调整大小，Shift 临时锁定比例，Alt 从中心缩放'
  return (
    <div className="isv-crop-controls" data-custom={s.custom} role="group" aria-label={tr('裁剪工具')}>
      <div className="isv-meta">
        <span title={filename}>{filename}</span>
        <output id="isv-crop-size" title={tr('当前裁剪尺寸，单位为原片像素')}>
          {dimensions} px
        </output>
      </div>
      <div className="isv-crop-ratio">
        <button
          type="button"
          aria-label={tr(lockLabel)}
          aria-pressed={s.locked}
          title={s.locked ? tr('解除比例锁定，保留当前裁剪框') : tr('锁定当前裁剪框的宽高比')}
          onClick={() => resetFocus(s.toggleLock)}
        >
          {s.locked ? <LockKeyhole size={15} /> : <LockKeyholeOpen size={15} />}
        </button>
        <select
          aria-label={tr('裁剪比例')}
          title={tr(ratioTitle)}
          value={aspect.key}
          onChange={(e) => resetFocus(() => s.choose(e.target.value))}
        >
          {special.map((name) => (
            <option key={name} value={name}>
              {name === original && aspect.key === original && aspect.reversed ? tr('原图比例 · 反向') : tr(name)}
            </option>
          ))}
          {groups.map(({ name, unit, choices }) => (
            <optgroup key={name} label={tr(name)}>
              {choices.map(([key, w, h]) => {
                const swap = key === aspect.key && aspect.reversed
                return (
                  <option key={key} value={key}>
                    {unit ? tr(key) + ' · ' + (swap ? h : w) + '×' + (swap ? w : h) + tr(unit) : tr(key)}
                  </option>
                )
              })}
            </optgroup>
          ))}
        </select>
        {s.custom && (
          <>
            {dimension('w')}
            <span aria-hidden="true">∶</span>
            {dimension('h')}
          </>
        )}
        <button
          type="button"
          aria-label={tr('横竖互换')}
          title={tr('横竖互换（X），原片方向不变')}
          disabled={!canFlip}
          onClick={() => resetFocus(s.flip)}
        >
          <ArrowLeftRight size={16} />
        </button>
      </div>
      <div className="isv-crop-guide">
        <select
          aria-label={tr('裁剪参考线')}
          title={tr('切换构图参考线（O）')}
          value={s.grid}
          onChange={(e) => resetFocus(() => s.selectGrid(e.target.value as Guide))}
        >
          {Object.entries(guides).map(([id, name]) => (
            <option key={id} value={id}>
              {tr(name)}
            </option>
          ))}
        </select>
        <button type="button" title={tr('裁剪框居中')} aria-label={tr('裁剪框居中')} onClick={() => resetFocus(s.center)}>
          <Focus size={15} />
        </button>
        <button
          type="button"
          title={tr('重置裁剪')}
          aria-label={tr('重置裁剪')}
          aria-keyshortcuts="R"
          onClick={() => resetFocus(s.reset)}
        >
          <RotateCcw size={15} />
        </button>
        <i aria-hidden="true" />
        <button
          type="button"
          aria-label={tr('适应窗口')}
          title={tr('适应窗口（0）')}
          onClick={() => resetFocus(() => s.zoom(true))}
        >
          <Maximize size={14} />
        </button>
        <button
          type="button"
          aria-label={tr('按原片尺寸查看')}
          title={tr('按原片尺寸查看（1） · 中键平移')}
          onClick={() => resetFocus(() => s.zoom(false))}
        >
          {percent}%
        </button>
      </div>
      <div className="isv-crop-actions isv-options">
        <button type="button" title={tr('取消（Esc）')} onClick={s.cancel}>
          <X size={14} />
          {tr('取消')}
        </button>
        <button
          type="button"
          title={tr('应用（Enter）')}
          className="isv-apply"
          onClick={s.apply}
          disabled={invalid}
        >
          <Check size={14} />
          {tr('应用')}
        </button>
      </div>
      {invalid && (
        <span role="alert" className="isv-crop-error">
          {!parseDimension(aspect.w) || !parseDimension(aspect.h)
            ? tr('宽高请填正数，可保留三位小数。')
            : tr('比例超出原片范围，短边需至少保留 1 个像素。')}
        </span>
      )}
    </div>
  )
}
