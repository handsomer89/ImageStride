import type { Crop } from '../../../core/model'
import type { Size } from './crop.ts'

export const free = '自由比例'
export const original = '原图比例'
export const current = '当前选框'
export const custom = '自定义比例'
export const special = [free, original, current, custom]

type Option = [name: string, w: number, h: number]
export const groups: { name: string; unit: string; choices: Option[] }[] = [
  {
    name: '摄影和屏幕',
    unit: '',
    choices: [
      ['1:1', 1, 1],
      ['3:2', 3, 2],
      ['2:3', 2, 3],
      ['4:3', 4, 3],
      ['3:4', 3, 4],
      ['4:5', 4, 5],
      ['5:4', 5, 4],
      ['16:9', 16, 9],
      ['9:16', 9, 16],
      ['2:1', 2, 1],
      ['1:2', 1, 2],
      ['21:9', 21, 9],
      ['9:21', 9, 21],
    ],
  },
  {
    name: '照片冲印 · 英寸',
    unit: '″',
    choices: [
      ['5 寸', 5, 3.5],
      ['6 寸', 6, 4],
      ['7 寸', 7, 5],
      ['8 寸', 8, 6],
      ['10 寸', 10, 8],
      ['12 寸', 12, 8],
    ],
  },
  {
    name: '证件照 · 毫米',
    unit: ' mm',
    choices: [
      ['一寸', 25, 35],
      ['大一寸', 33, 48],
      ['小二寸', 35, 45],
      ['二寸', 35, 49],
      ['方形', 51, 51],
    ],
  },
]

export type Aspect = { key: string; w: string; h: string; reversed?: boolean }
const presets = groups.flatMap((group) => group.choices)
const asSize = (key: string, w: number, h: number): Aspect => ({ key, w: String(w), h: String(h) })

export function chooseAspect(key: string, photo: Size, box: Crop): Aspect {
  if (key === original) return asSize(key, photo.w, photo.h)
  const w = photo.w * box.w,
    h = photo.h * box.h
  if (key === custom) return asSize(key, Math.max(1, Math.round(w)), Math.max(1, Math.round(h)))
  if (key === current) return asSize(key, w, h)
  const preset = presets.find(([name]) => name === key)
  return preset ? asSize(...preset) : asSize(free, 0, 0)
}

// Preserve the physical preset's name and show the actual direction in its
// label. Named aspect pairs such as 3:2 and 2:3 already have both entries.
export function swapAspect(aspect: Aspect, photo: Size, box: Crop): Aspect {
  const a = aspect.key === free ? chooseAspect(current, photo, box) : aspect
  const inverse = groups[0].choices.find(([id]) => id === a.h + ':' + a.w)
  if (a.key.includes(':') && inverse) return asSize(...inverse)
  return { key: a.key, w: a.h, h: a.w, reversed: !a.reversed }
}
export function parseDimension(input: string) {
  const trimmed = input.trim().normalize('NFKC').replace(',', '.')
  return /^(?:\d{1,6}(?:\.\d{0,3})?|\.\d{1,3})$/.test(trimmed) ? Number(trimmed) : 0
}
export function ratioFor(a: Aspect, photo: Size) {
  if (a.key === free) return 0
  const number = a.key === custom ? parseDimension : Number
  const w = number(a.w),
    h = number(a.h)
  if (!(w > 0 && h > 0)) return 0
  // At least one source pixel must fit on each side of the crop.
  if (w / h > photo.w || h / w > photo.h) return 0
  return (w * photo.h) / (h * photo.w)
}
