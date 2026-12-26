import { useState } from 'react'
import {
  defaultFinish,
  hasInk,
  hasPrimary,
  primaries,
  ranges,
  type Range,
  type Ink,
  type FinishSettings,
} from '../../engine/finishing/settings.ts'
import { Control, Reset, type Block } from './Controls'

const names = {
  red: '红色',
  yellow: '黄色',
  green: '绿色',
  cyan: '青色',
  blue: '蓝色',
  magenta: '洋红',
  white: '白色',
  neutral: '中性色',
  black: '黑色',
}
const swatch = {
  red: '#ef5e59',
  yellow: '#f4cb50',
  green: '#77d272',
  cyan: '#67d8d4',
  blue: '#5786ff',
  magenta: '#e472da',
  white: '#f7f8fc',
  neutral: '#919399',
  black: '#18191c',
}
const chroma: Record<keyof Ink, [string, string, string]> = {
  cyan: ['青色', swatch.red, swatch.cyan],
  magenta: ['洋红', swatch.green, swatch.magenta],
  yellow: ['黄色', swatch.blue, swatch.yellow],
  black: ['黑色', swatch.white, '#34363c'],
}
const defaults = defaultFinish()
const gradient = (a: string, b: string) => 'linear-gradient(90deg,' + a + ',#999 50%,' + b + ')'
export function Selective({ value, onChange }: Block<FinishSettings['selective']>) {
  const [range, choose] = useState<Range>('red')
  return (
    <>
      <div className="fin-ranges" role="group" aria-label="可选颜色范围">
        {ranges.map((k) => (
          <button
            type="button"
            key={k}
            aria-label={'选择' + names[k] + '范围'}
            title={names[k]}
            aria-pressed={range === k}
            onClick={() => choose(k)}
          >
            <span style={{ background: swatch[k] }} />
            {hasInk(value[k]) && <i />}
          </button>
        ))}
      </div>
      <div className="fin-row">
        <span className="fin-current-name">{names[range]}</span>
        <div className="fin-segment" role="group" aria-label="可选颜色调整方式">
          {[true, false].map((relative) => (
            <button
              key={String(relative)}
              type="button"
              aria-pressed={relative === value.relative}
              title={relative ? '按通道剩余空间调整，过渡更柔和' : '按选区权重直接增减颜色值'}
              onClick={() => onChange({ ...value, relative }, relative ? '相对可选颜色' : '绝对可选颜色')}
            >
              {relative ? '相对' : '绝对'}
            </button>
          ))}
        </div>
        <Reset
          title={names[range] + '范围'}
          active={hasInk(value[range])}
          onClick={() =>
            onChange({ ...value, [range]: defaults.selective[range] }, '重置' + names[range] + '范围')
          }
        />
      </div>
      {(Object.keys(chroma) as (keyof Ink)[]).map((k) => {
        const [name, a, b] = chroma[k]
        return (
          <Control
            key={k}
            name={name}
            full={'可选颜色 ' + names[range] + ' ' + name}
            value={value[range][k]}
            bg={gradient(a, b)}
            update={(n, title) => onChange({ ...value, [range]: { ...value[range], [k]: n } }, title)}
          />
        )
      })}
      <p className="fin-note">
        {value.relative ? '相对调整根据各通道可用空间改变颜色。' : '绝对调整按所选颜色的占比直接增减通道值。'}
      </p>
    </>
  )
}

const hues = { red: ['#ed71d0', '#ffc457'], green: ['#f0ce64', '#67d9d3'], blue: ['#64d7d6', '#be7aff'] }
export function Calibration({ value, onChange }: Block<FinishSettings['calibration']>) {
  return (
    <>
      <Control
        name="阴影色调"
        full="校准阴影色调"
        value={value.shadowTint}
        bg={gradient(swatch.green, swatch.magenta)}
        update={(n, title) => onChange({ ...value, shadowTint: n }, title)}
      />
      {primaries.map((k) => {
        const name = names[k][0] + '原色'
        const primary = value[k]
        return (
          <div className="fin-separated" key={k}>
            <div className="fin-row">
              <span className="fin-primary">
                <i style={{ background: swatch[k] }} />
                {name}
              </span>
              <Reset
                title={name}
                active={hasPrimary(primary)}
                onClick={() => onChange({ ...value, [k]: defaults.calibration[k] }, '重置' + name)}
              />
            </div>
            <Control
              name="色相"
              full={name + '色相'}
              value={primary.hue}
              bg={gradient(hues[k][0], hues[k][1])}
              update={(n, title) => onChange({ ...value, [k]: { ...primary, hue: n } }, title)}
            />
            <Control
              name="饱和度"
              full={name + '饱和度'}
              value={primary.saturation}
              bg={gradient('#777', swatch[k])}
              update={(n, title) => onChange({ ...value, [k]: { ...primary, saturation: n } }, title)}
            />
          </div>
        )
      })}
    </>
  )
}
