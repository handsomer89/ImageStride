import type { Photo } from '../core/model.ts'
export function byteCandidate(photo: Partial<Pick<Photo, 'raw' | 'precisionSource' | 'transparent' | 'sample'>>) {
  return !photo.raw && photo.precisionSource !== 'png16' && !photo.transparent && photo.sample === undefined
}
