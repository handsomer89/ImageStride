import type { Photo } from './model.ts'

export function splitPhotoName(name: string) {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? { stem: name.slice(0, dot), extension: name.slice(dot) } : { stem: name, extension: '' }
}

// A copy can outlive the catalog entry for its source. Keep only a basename,
// never a path, and support earlier copies with a still-present original.
export function copySourceName(photo: Photo, photos: readonly Photo[]) {
  if (!photo.copyOf) return
  return (photo.sourceName || photos.find((p) => p.id === photo.copyOf)?.name)?.split(/[\\/]/).pop()
}

const key = (value: string) => value.normalize('NFKC').trim().toLowerCase()
const reserved = /^(con|conin\$|conout\$|aux|nul|prn|clock\$|com\d|lpt\d)$/i
const invalid = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}<>:"/\\|?*]/u

// Names that differ only by their camera extension would collide when both
// are exported as JPEG or PNG. Compare the stems across the entire project.
export function copyNameContext(photos: readonly Photo[], photo: Photo) {
  const source = copySourceName(photo, photos)
  const used = new Set<string>()
  for (const p of photos) if (p.id !== photo.id) used.add(key(splitPhotoName(p.name).stem))
  if (source) used.add(key(splitPhotoName(source).stem))
  const { stem, extension } = splitPhotoName(photo.name)
  return { stem, extension, source, taken: (input = stem) => used.has(key(input)) }
}

export function checkCopyName(context: ReturnType<typeof copyNameContext>, input: string) {
  const stem = input.normalize('NFC')
  const canonical = key(stem)
  if (!canonical) return '请填写副本名称'
  if (Array.from(stem).length > 64) return '副本名称最多 64 个字符'
  if (invalid.test(stem) || invalid.test(canonical)) return '名称不能包含路径、特殊符号或隐藏字符'
  if (stem !== stem.trim() || canonical.startsWith('.') || canonical.endsWith('.'))
    return '名称首尾不能使用空格或句点'
  if (reserved.test(canonical.split('.')[0].trim())) return '该名称由系统保留，请换一个名称'
  if (/\.[a-z][a-z0-9]{1,8}$/i.test(canonical) || canonical.endsWith('.3fr'))
    return '只填写副本名称，无需输入扩展名'
  if (context.taken(stem)) return '项目中已有同名照片，请换一个名称'
  return ''
}
