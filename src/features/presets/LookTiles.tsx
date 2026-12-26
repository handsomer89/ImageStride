import { useEffect, useRef } from 'react'
import { Heart, ArrowUpRight, ChevronDown, ChevronRight, Settings2, Sparkles } from 'lucide-react'
import type { Item } from '../../core/presets/library'
import { kindLabels } from '../../core/presets/library'
import { blank, copyValues, type Preset } from '../../core/model'
import { renderPixels } from '../../engine/render'
import { modelRequirements } from './RequiredModels'
import { presetIncludes } from '../../core/presets/capture'

function Thumbnail({ image, preset, raw }: { image: ImageData; preset: Preset; raw?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const node = canvas.current!
    const ctx = node.getContext('2d')!
    ctx.clearRect(0, 0, image.width, image.height)
    // Never load a model, retain a photo on disk or request a full-size
    // preview for each tile. AI and spatial effects run on the main viewer.
    const draw = () => {
      const edit = copyValues(blank(), preset)
      const { mixer, curves, lut, develop, lighting } = preset
      const pixels = renderPixels(image, {
        ...edit,
        mixer,
        curves,
        lut,
        develop: !raw && develop?.profile ? { ...develop, profile: undefined } : develop,
        finish: preset.finish,
        lighting: lighting && !lighting.useDepth ? lighting : undefined,
      })
      ctx.putImageData(pixels, 0, 0)
    }
    if (typeof IntersectionObserver === 'undefined') {
      draw()
      return
    }
    const observer = new IntersectionObserver(
      (records) => {
        if (!records.some((r) => r.isIntersecting)) return
        observer.disconnect()
        draw()
      },
      { rootMargin: '70px' },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [image, preset, raw])
  return <canvas ref={canvas} width={image.width} height={image.height} aria-hidden="true" />
}

type Props = {
  raw?: boolean
  group: string
  entries: Item[]
  collapsed: boolean
  toggle: () => void
  pack: () => void
  settings?: () => void
  moveHere?: () => void
  selected?: string
  picks: string[]
  favorites: string[]
  image: ImageData
  hover: (item?: Item) => void
  select: (item: Item) => void
  favorite: (item: Item) => void
  apply: (item: Item) => void
  manage: (item: Item) => void
  list: boolean
  creative: boolean
}

export default function LookTiles({
  raw,
  group,
  entries,
  collapsed,
  toggle,
  pack,
  settings,
  moveHere,
  selected,
  picks,
  favorites,
  image,
  hover,
  select,
  favorite,
  apply,
  manage,
  list,
  creative,
}: Props) {
  return (
    <section className="lb-group" aria-label={group}>
      <div className="lb-heading">
        <button
          aria-label={group}
          aria-expanded={!collapsed}
          onClick={toggle}
          title={entries.length ? '单击展开或收起，右键批量分享' : undefined}
          onContextMenu={(e) => {
            e.preventDefault()
            if (entries.length) pack()
          }}
        >
          {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
          <span>{group}</span>
          <small>{entries.length}</small>
        </button>
        {settings && (
          <button aria-label={'管理分类「' + group + '」'} title="重命名或删除分类" onClick={settings}>
            <Settings2 size={14} />
          </button>
        )}
      </div>
      {!collapsed &&
        (entries.length ? (
          <div className={'lb-tiles' + (list ? ' is-list' : '')}>
            {entries.map((item) => {
              const { id, preset: p, kind } = item
              const active = selected === id,
                star = favorites.includes(id)
              const effect = kindLabels[kind]
              const sections = presetIncludes(p)
              const ai = modelRequirements(p).length > 0
              const label = ai ? '含模型步骤' : effect
              return (
                <div
                  className={
                    'lb-cell' + (active ? ' is-current' : '') + (picks.includes(id) ? ' is-picked' : '')
                  }
                  key={id}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    hover()
                    manage(item)
                  }}
                >
                  <div className="look-grid">
                    <button
                      aria-pressed={active}
                      aria-label={p.name}
                      title={
                        p.name +
                        ' · ' +
                        effect +
                        (ai ? ' · 含模型步骤' : '') +
                        '\n' +
                        sections.join('、') +
                        '\n双击套用，右键管理'
                      }
                      onMouseEnter={() => hover(item)}
                      onMouseLeave={() => hover()}
                      onClick={() => select(item)}
                      onDoubleClick={() => apply(item)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          apply(item)
                        }
                        if (e.key === 'F2') {
                          e.preventDefault()
                          manage(item)
                        }
                      }}
                    >
                      <Thumbnail image={image} preset={p} raw={raw} />
                      <span>{p.name}</span>
                    </button>
                  </div>
                  {(ai || kind !== 'color') && (
                    <small className={'lb-kind' + (ai ? ' is-ai' : '')} title={label}>
                      {ai && <Sparkles size={10} />} {effect}
                    </small>
                  )}
                  <button
                    className={'lb-heart' + (star ? ' is-marked' : '')}
                    onClick={() => favorite(item)}
                    aria-label={'收藏「' + p.name + '」'}
                    title={star ? '取消收藏' : '添加到收藏'}
                    aria-pressed={star}
                  >
                    <Heart size={14} fill={star ? 'currentColor' : 'none'} />
                  </button>
                  <button
                    className="lb-use"
                    aria-label={'一键应用「' + p.name + '」'}
                    title={creative ? '应用到所选照片' : '一键应用到当前照片'}
                    onClick={(e) => {
                      if (e.detail <= 1) apply(item)
                    }}
                  >
                    <ArrowUpRight size={14} />
                  </button>
                </div>
              )
            })}
          </div>
        ) : (
          <p>
            {moveHere ? (
              <button className="lb-move-here" aria-label={'移入预设到「' + group + '」'} onClick={moveHere}>
                ＋ 移入预设
              </button>
            ) : (
              '选择这个分类后，可直接导入 XMP 或 ISLOOK。'
            )}
          </p>
        ))}
    </section>
  )
}
