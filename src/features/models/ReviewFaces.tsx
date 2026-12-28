import { tr } from '../../i18n/index'
import { useLayoutEffect, useRef } from 'react'
import type { FaceOption } from './skinRecipe'

function FaceIcon({ image, face }: { image: HTMLCanvasElement; face: FaceOption['face'] }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const canvas = ref.current!
    const ctx = canvas.getContext('2d')!
    const radius = Math.max(8, face.size * image.width * 0.7)
    ctx.imageSmoothingQuality = 'high'
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(
      image,
      face.x * image.width - radius,
      face.y * image.height - radius,
      2 * radius,
      2 * radius,
      0,
      0,
      canvas.width,
      canvas.height,
    )
  }, [face, image])
  return <canvas aria-hidden="true" ref={ref} width={88} height={88} />
}

export default function ReviewFaces({
  image,
  options,
  selected,
  onSelect,
}: {
  image: HTMLCanvasElement
  options: FaceOption[]
  selected: number
  onSelect: (index: number) => void
}) {
  const row = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const holder = row.current!
    const active = holder.querySelector<HTMLButtonElement>('[aria-pressed=true]')
    if (active) holder.scrollLeft = active.offsetLeft + (active.offsetWidth - holder.clientWidth) / 2
  }, [options, selected])
  return (
    <div className="ar-faces" ref={row} role="group" aria-label={tr('选择试算人脸')}>
      {options.map(({ index, face }, i) => (
        <button
          key={index}
          type="button"
          aria-label={tr('试算人脸 {0}', (i + 1))}
          aria-pressed={index === selected}
          title={tr('只比较第 {0} 张脸', (i + 1))}
          onClick={() => onSelect(index)}
        >
          <FaceIcon image={image} face={face} />
        </button>
      ))}
    </div>
  )
}
