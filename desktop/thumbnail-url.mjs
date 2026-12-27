// Same origin as the editor so its canvas can read pixels without a CORS exception.
export const thumbnailBase = 'stride://editor/thumbnail/'
const token = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
export function isThumbnailURL(url) {
  return typeof url === 'string' && url.startsWith(thumbnailBase) && token.test(url.slice(thumbnailBase.length))
}
