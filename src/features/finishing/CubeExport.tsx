import { tr } from '../../i18n/index'
import { useState } from 'react'
import { Download } from 'lucide-react'
import { finishCube, type CubeSize } from '../../engine/finishing/cube.ts'
import { hasFinish, type FinishSettings } from '../../engine/finishing/settings.ts'
import { downloadPreset } from '../editor/PresetFiles'

export default function CubeExport({ value }: { value: FinishSettings }) {
  const [size, choose] = useState<CubeSize>(33)
  const [message, show] = useState<{ current: FinishSettings; text: string }>()
  const status = message?.current === value ? message.text : ''
  const active = hasFinish(value)
  function save() {
    try {
      const name = 'ImageStride-Finish-' + size + '.cube'
      downloadPreset(finishCube(value, size), name)
      show({ current: value, text: tr('已发起下载 · {0}', name) })
    } catch (error) {
      show({ current: value, text: error instanceof Error ? error.message : '未能导出 LUT' })
    }
  }
  return (
    <section className="fin-export" aria-label={tr('导出后调色 LUT')}>
      <p className="fin-note">
        {tr('仅导出本面板的颜色效果和当前总强度。原片、基础调色、人像和其他效果不写入文件。')}
      </p>
      <div className="fin-row">
        <div className="fin-segment" role="group" aria-label={tr('LUT 阶数')}>
          {([17, 33] as const).map((n) => (
            <button
              type="button"
              key={n}
              aria-pressed={size === n}
              onClick={() => {
                choose(n)
                show(undefined)
              }}
            >
              {tr('{0} 阶', n)}
            </button>
          ))}
        </div>
        <button className="fin-save" type="button" onClick={save} disabled={!active}>
          <Download size={13} />
          {tr('导出 .cube')}
        </button>
      </div>
      <p role="status" className="fin-note">
        {!active
          ? tr('先启用本面板并调整参数。')
          : tr(status) || (size === 33 ? tr('33 阶保留更多颜色过渡。') : tr('17 阶体积小，适合快速试色。'))}
      </p>
    </section>
  )
}
