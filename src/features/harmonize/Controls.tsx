import { tr } from '../../i18n/index'
import { toolList } from '../editor/toolLabels'
import { RotateCcw, ShieldCheck } from 'lucide-react'
import { labels, type Photo } from '../../core/model'
import {
  categories,
  defaults,
  type Controls as Settings,
  type Field,
  type Plan,
} from '../../engine/harmonize'
import { Slider } from '../editor/Adjust'

const format = (field: Field, value: number) =>
  (value > 0 ? '+' : '') + value.toFixed(field === 'exposure' ? 2 : 0)

type Props = {
  current?: Photo
  plan?: Plan
  options: Settings
  set: (settings: Settings) => void
  included: boolean
  toggle: () => void
  individual?: number
  adjust: (value?: number) => void
}

export default function Controls({
  current,
  plan,
  options,
  set,
  included,
  toggle,
  individual,
  adjust,
}: Props) {
  const strength = (value: number) => set({ ...options, strength: value })
  return (
    <aside className="hm-options" aria-label={tr('统一设置')}>
      <section>
        <div className="hm-heading">
          <strong>{tr('统一设置')}</strong>
          <button title={tr('重置统一设置')} aria-label={tr('重置统一设置')} onClick={() => set(defaults)}>
            <RotateCcw size={14} />
          </button>
        </div>
        <Slider
          name="强度"
          accessibleName="统一强度"
          value={options.strength}
          min={0}
          max={100}
          reset={defaults.strength}
          onDrag={strength}
          onCommit={strength}
        />
        {categories.map(({ key, title, hint }) => (
          <label className="hm-field" key={key}>
            <input
              type="checkbox"
              checked={options[key]}
              aria-label={tr('统一{0}', tr(title))}
              onChange={() => set({ ...options, [key]: !options[key] })}
            />
            <span>
              {tr(title)}
              <small>{tr(hint)}</small>
            </span>
          </label>
        ))}
      </section>
      <section>
        <label title={tr('检测白衣、婚纱等高亮纹理，按通道限制增益，必要时改为提亮阴影')}>
          <input
            type="checkbox"
            checked={options.texture}
            onChange={() => set({ ...options, texture: !options.texture })}
          />
          {tr('保护亮部纹理')}
        </label>
        <label title={tr('根据已识别的脸部和画面暖色区域，限制亮度、对比和色彩偏移')}>
          <input
            type="checkbox"
            checked={options.skin}
            onChange={() => set({ ...options, skin: !options.skin })}
          />
          {tr('保护肤色')}
        </label>
        <label title={tr('已手动调整的数值不变，其他项目仍可统一')}>
          <input
            type="checkbox"
            checked={options.protect}
            onChange={() => set({ ...options, protect: !options.protect })}
          />
          {tr('保留手动调整')}
        </label>
      </section>
      {current && (
        <section key={current.id}>
          <div className="hm-heading">
            <strong>{tr('本图参数')}</strong>
            <label>
              <input type="checkbox" checked={included} onChange={toggle} />
              {tr('参与统一')}
            </label>
          </div>
          <label title={tr('只为当前照片单独设置强度，其余照片不变')}>
            <input
              type="checkbox"
              checked={individual !== undefined}
              onChange={(e) => adjust(e.target.checked ? options.strength : undefined)}
            />
            {tr('本张单独设置强度')}
          </label>
          {individual !== undefined && (
            <Slider
              name="本张"
              accessibleName="本图强度"
              value={individual}
              reset={options.strength}
              onDrag={adjust}
              onCommit={adjust}
            />
          )}
          {!plan ? (
            <small>{tr('获得两张照片的分析结果后显示参数。')}</small>
          ) : (
            <>
              {!!plan.fields.length && <small className="hm-basis">{tr(plan.basis)}</small>}
              {plan.notes.map((text) => (
                <small className="hm-tip" key={text}>
                  {tr(text)}
                </small>
              ))}
              {plan.fields.length ? (
                <dl className="hm-values">
                  {plan.fields.map((k) => (
                    <div key={k}>
                      <dt>{tr(labels[k])}</dt>
                      <dd>{format(k, current.edit.values[k])}</dd>
                      <dd>→</dd>
                      <dd>{format(k, plan.edit.values[k])}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <small>
                  {(individual ?? options.strength) ? tr('没有可调整的项目') : tr('强度为 0，保留当前效果')}
                </small>
              )}
              {!!plan.protected.length && (
                <p className="hm-kept">
                  <ShieldCheck size={13} />
                  {tr('保留')} {toolList(plan.protected.map((k) => labels[k]))}
                </p>
              )}
            </>
          )}
        </section>
      )}
    </aside>
  )
}
