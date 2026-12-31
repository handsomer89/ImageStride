// The viewer has already applied pane width, zoom and DPR. Undo its crop to
// find the minimum long edge for a temporary gesture input. Round up so
// resizes by a few pixels can share one input throughout a gesture.
export function displayDemand(imageWidth: number, imageHeight: number, w = 1, h = 1) {
  const edge = Math.max(imageWidth / w, imageHeight / h)
  return Number.isFinite(edge) && edge > 0 ? Math.ceil(edge / 64) * 64 : 0
}
