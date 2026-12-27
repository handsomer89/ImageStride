import './examples.css'
import { examples } from './examples'

export default function ToolExample({ label }: { label: string }) {
  const match = examples.get(label)
  if (!match) return null
  const { sheet, index } = match
  return (
    <span
      aria-hidden="true"
      className={'tool-example example-' + sheet}
      data-monochrome={label === '老照片修复'}
    >
      {[0, 1].map((side) => {
        // A little inset keeps the grid edges outside even a fractional DPI crop.
        const column = (index % 2) * 2 + side
        const row = Math.floor(index / 2)
        return (
          <span
            key={side}
            style={{
              backgroundPosition: ((column + 0.07) / 3.14) * 100 + '% ' + ((row + 0.022) / 3.044) * 100 + '%',
            }}
          />
        )
      })}
    </span>
  )
}
