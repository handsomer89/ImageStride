const { noiseBin, estimateFromBin } = require('./sampling.mjs')

function estimateNoise(rgba, width, height) {
  const stride = 4 * width
  const median = noiseBin(width, height, (y, rows) => rgba.subarray(y * stride, (y + rows) * stride))
  return estimateFromBin(median)
}

function noiseLevel(estimated, strength) {
  // Keep enough range for correlated camera noise after demosaicing.
  const baseline = Math.min(38, Math.max(8, estimated))
  return Math.min(55, baseline * (0.4 + strength / 100))
}
module.exports = { estimateNoise, noiseLevel }
