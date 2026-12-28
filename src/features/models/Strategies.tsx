import { tr } from '../../i18n/index'
import { useEffect, useRef, useState } from 'react'
import AlgorithmReview from './AlgorithmReview'
import { comparisonFeatures, type ComparisonFeature } from './compare'
import { Check, CircleHelp, Columns2, Download, SlidersHorizontal, Zap, Sparkles } from 'lucide-react'
import {
  automaticPreferences,
  preferenceModels,
  presetPreferences,
  strategies,
  resolveChoice,
} from '../../core/strategies'
import { setPreferences, installed, busy, type ModelLibrary } from '../../platform/models'
import type { ModelId } from '../../platform/modelTypes'
import './strategies.css'

type Props = {
  photo?: import('../../core/model').Photo
  feature?: string
  original?: HTMLCanvasElement
  gpu: boolean
  library: ModelLibrary
  pick: (ids: ModelId[]) => void
}

const speed: Record<string, string> = {
  'faces.group': '多人优先',
  'faces.base': '快速',
  'pose.heavy': '精细',
  'pose.lite': '快速',
  'repair.neural': '局部修补',
  'repair.hybrid': '纹理优先',
  'repair.classic': '快速',
  'texture.frequency': '保留细纹',
  'texture.neutral': '平整明暗',
  'texture.smooth': '快速',
  'match.sface': '相似度筛选',
  'match.manual': '人工核对',
  'tone.neural': '局部光影',
  'tone.classic': '快速',
  'cutout.biref': '完整主体',
  'cutout.biref-lite': '轻量主体',
  'cutout.matte': '发丝细节',
  'cutout.semantic': '快速',
  'depth.depth-full': '全精度',
  'depth.depth': '省显存',
  'noise.denoise': '实拍去噪',
  'noise.drunet': '颗粒噪声',
  'noise.manual': '即时',
  'upscale.detail': '细节优先',
  'upscale.quick': '轻量',
  'upscale.bicubic': '经典',
}

export default function Strategies({ library, pick, feature, original, gpu, photo }: Props) {
  const [compare, show] = useState<ComparisonFeature>()
  const section = useRef<HTMLElement>(null)
  useEffect(() => {
    section.current?.scrollIntoView({ block: 'center' })
  }, [feature])
  const prefs = library.preferences
  const recommended = automaticPreferences(library.recommendation?.tier ?? 'light', installed)
  const missing = (ids: ModelId[]) => ids.filter((id) => !installed(id) && !busy(id))
  const need = missing(preferenceModels(prefs))
  const size = (ids: ModelId[]) => {
    const total = library.catalog.reduce((n, m) => n + (ids.includes(m.id) ? m.bytes : 0), 0)
    return (total / 1048576).toFixed(1) + ' MiB'
  }
  return (
    <>
      <div className="ms-head">
        <strong>
          <SlidersHorizontal size={15} />
          {tr('按功能选择')}
        </strong>
        <button aria-pressed={library.automatic} onClick={() => setPreferences()}>
          {tr('自动')}
        </button>
        <button onClick={() => setPreferences(presetPreferences())}>
          <Sparkles size={13} />
          {tr('画质优先')}
        </button>
        <button onClick={() => setPreferences(presetPreferences(true))}>
          <Zap size={13} />
          {tr('轻量优先')}
        </button>
      </div>
      <div className="mc-scroll ms-scroll">
        {library.error && (
          <p role="alert" className="mc-warn">
            {tr(library.error)}
          </p>
        )}
        {strategies.map((f) => {
          const { active, selected, missing: absent } = resolveChoice(f.name, prefs, installed)
          const downloadable = missing(absent)
          const review = comparisonFeatures.find((k) => k === f.name)
          const compareReady =
            original && review && f.choices.filter((c) => c.requires.every(installed)).length > 1
          return (
            <section
              className={'ms-section' + (feature === f.name ? ' is-relevant' : '')}
              ref={feature === f.name ? section : undefined}
              key={f.name}
              data-feature={f.name}
              aria-label={tr(f.title)}
            >
              <div className="ms-list">
                <strong>{tr(f.title)}</strong>
                <div role="group" aria-label={tr('{0}算法', tr(f.title))}>
                  {f.choices.map((choice) => (
                    <button
                      key={choice.id}
                      aria-pressed={choice.id === selected.id}
                      title={tr(choice.description)}
                      aria-label={tr(choice.label)}
                      onClick={() => setPreferences({ ...prefs, [f.name]: choice.id })}
                    >
                      {choice.id === selected.id && <Check size={13} />}
                      {tr(choice.label)}
                      {recommended[f.name] === choice.id && <em>{tr('推荐')}</em>}
                    </button>
                  ))}
                </div>
                {original && review && (
                  <button
                    className="ms-compare"
                    disabled={!compareReady}
                    aria-label={tr('{0}本图对比', tr(f.title))}
                    title={
                      compareReady
                        ? tr('用当前照片试算，不会修改编辑')
                        : tr('至少两种方案可用时可在当前照片上对比')
                    }
                    onClick={() => show(review)}
                  >
                    <Columns2 size={14} />
                    {tr('本图对比')}
                  </button>
                )}
              </div>
              <div className="ms-meta">
                <span className="ms-hint">{tr(speed[f.name + '.' + selected.id])}</span>
                <span>{selected.requires.length ? size(selected.requires) : tr('内置')}</span>
                {active === selected ? (
                  <span className="ms-ready">{tr('可用')}</span>
                ) : (
                  <span className="ms-fallback">
                    {busy(absent[0])
                      ? tr('正在准备')
                      : active
                        ? tr('当前使用 {0}', tr(active.label))
                        : tr('尚未安装')}
                  </span>
                )}
                {downloadable.length > 0 && (
                  <button onClick={() => pick(downloadable)}>
                    <Download size={13} />
                    {tr('选择下载 ·')} {size(downloadable)}
                  </button>
                )}
              </div>
              <p>{tr(selected.description)}</p>
            </section>
          )
        })}
        <p className="ms-footnote">
          {tr(
            '使用「自然美肤」时，会一起应用祛瑕、匀肤和磨皮方案。智能选区使用 Selfie Multiclass。测试耗时来自 RTX 5070 Ti，实际速度取决于照片和设备。',
          )}
        </p>
      </div>
      <footer>
        <div>
          <CircleHelp size={17} />
          <span>
            {tr('选择即时保存，只影响之后的新操作。已有照片保留原来的效果。')}
            <br />
            {tr('缺少首选模型时先用可用方案，不会自动下载。')}
          </span>
        </div>
        <button className="primary" disabled={!need.length} onClick={() => pick(need)}>
          {need.length ? tr('选择缺少的模型 · {0}', size(need)) : tr('所选方案均已就绪')}
        </button>
      </footer>
      {compare && original && (
        <AlgorithmReview
          photo={photo}
          feature={compare}
          original={original}
          gpu={gpu}
          onSelect={(id) => {
            setPreferences({ ...prefs, [compare]: id })
            show(undefined)
          }}
          onClose={() => show(undefined)}
        />
      )}
    </>
  )
}
