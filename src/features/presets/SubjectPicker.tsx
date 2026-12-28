import { tr } from '../../i18n/index'
import { useEffect, useRef } from 'react'
import { UsersRound } from 'lucide-react'
import type { RecipeSource } from './subjectChoices'

function Avatar({ image, source }: { image: HTMLCanvasElement; source: RecipeSource }) {
  const target = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const area = source.area,
      canvas = target.current
    if (!canvas || !area) return
    const r = Math.max(8, area.size * image.width * 0.72)
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, 72, 72)
    ctx.drawImage(image, area.x * image.width - r, area.y * image.height - r, r * 2, r * 2, 0, 0, 72, 72)
  }, [image, source])
  return <canvas aria-hidden="true" ref={target} width={72} height={72} />
}

export default function SubjectPicker({
  choices,
  index,
  select,
  image,
}: {
  choices: RecipeSource[]
  index: number
  select: (index: number) => void
  image?: HTMLCanvasElement
}) {
  if (!choices.length) return null
  return (
    <section className="sy-person">
      <div className="sy-subjects" role="group" aria-label={tr('人像参数来源')}>
        <button aria-pressed={index === -1} onClick={() => select(-1)}>
          <UsersRound size={16} />
          {tr('共用参数')}
        </button>
        {choices.map((source, i) => (
          <button
            aria-label={tr('提取{0}的调整', tr(source.label))}
            aria-pressed={i === index}
            key={i}
            onClick={() => select(i)}
          >
            {image && source.area && <Avatar image={image} source={source} />}
            {tr(source.label)}
          </button>
        ))}
      </div>
      <p>
        {index === -1
          ? tr('检测到单人调整。点头像可把该人的精修参数保存为通用效果。')
          : tr('将{0}的调整合并到共用参数。套用时对所有可识别的人生效，不保存头像或身份。', tr(choices[index].label))}
      </p>
    </section>
  )
}
