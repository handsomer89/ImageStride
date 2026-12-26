import { modified, sizeOf, type Photo } from '../../core/model.ts'
import { cameraLabel, type CameraInfo } from '../../engine/develop/settings.ts'
import type { PhotoInfo as SourceInfo } from '../../platform/desktop.ts'

export type InfoRow = [label: string, value: string]

function text(value: unknown) {
  if (typeof value !== 'string') return ''
  const clean = value.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim()
  return /^(?:unknown|none|n\/a|0|-+|未知)$/i.test(clean) ? '' : clean
}
function positive(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0
}
export function fileSize(n: number) {
  if (!Number.isSafeInteger(n) || n < 0) return ''
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let i = 0
  while (n >= 1024 && i + 1 < units.length) {
    n /= 1024
    i++
  }
  return Number(n.toFixed(2)) + ' ' + units[i]
}

// Only present the supported fields. Do not surface paths, IDs, GPS,
// author names or arbitrary metadata. Capture time stays in camera local time.
function cameraRows(source: SourceInfo, saved?: CameraInfo) {
  const rows: InfoRow[] = []
  const camera = { ...saved, ...source.camera }
  const make = text(camera.make)
  const model = text(camera.model)
  const name =
    make && model.toLowerCase().startsWith(make.toLowerCase())
      ? model
      : [make, model].filter(Boolean).join(' ')
  const lens = text(source.lens)
  const taken = text(source.taken)
  if (name) rows.push(['相机', name])
  if (lens) rows.push(['镜头', lens])
  const exposure = cameraLabel({
    iso: positive(camera.iso) ? camera.iso : undefined,
    shutter: positive(camera.shutter) ? camera.shutter : undefined,
    aperture: positive(camera.aperture) ? camera.aperture : undefined,
    focalLength: positive(camera.focalLength) ? camera.focalLength : undefined,
  })
  if (exposure) rows.push(['拍摄参数', exposure])
  if (taken) rows.push(['拍摄时间', taken])
  return rows
}

const pixels = (width: number, height: number) => width + ' × ' + height + ' px'
export function photoInfoRows(photo: Photo, source: SourceInfo = {}) {
  const name = text(photo.name.split(/[\\/]/).pop()) || '未命名照片'
  const ext = /\.([a-z0-9]{1,10})$/i.exec(name)?.[1]?.toUpperCase()
  const format = ext === 'JPG' ? 'JPEG' : ext === 'TIF' ? 'TIFF' : ext
  const file: InfoRow[] = []
  const kind = [
    photo.raw && format !== 'RAW' ? 'RAW' : '',
    format,
    photo.copyOf ? '虚拟副本' : '',
    photo.sample !== undefined ? '示例图' : '',
  ]
    .filter(Boolean)
    .join(' · ')
  if (kind) file.push(['文件类型', kind])
  const original = photo.copyOf && text(photo.sourceName?.split(/[\\/]/).pop())
  if (original) file.push(['原片名', original])
  const bytes = photo.sample !== undefined || source.bytes === undefined ? '' : fileSize(source.bytes)
  if (bytes) file.push(['文件大小', bytes])
  file.push(['原始尺寸', pixels(photo.width, photo.height)])
  const current = sizeOf(photo)
  if (photo.edit.crop) file.push(['裁剪尺寸', pixels(current.width, current.height)])
  else if (photo.edit.rotation % 2) file.push(['旋转后尺寸', pixels(current.width, current.height)])
  const mark = photo.rejected ? '排除' : photo.flag ? '留用' : '未标旗'
  const selection: InfoRow[] = [
    ['星级', photo.stars ? photo.stars + ' 星' : '未评分'],
    ['旗标', [mark, photo.label ? photo.label + '色标' : ''].filter(Boolean).join(' · ')],
    ['状态', (modified(photo.edit) ? '已编辑' : '未编辑') + ' · ' + (photo.exported ? '已导出' : '未导出')],
  ]
  return { name, file, camera: photo.sample !== undefined ? [] : cameraRows(source, photo.camera), selection }
}
