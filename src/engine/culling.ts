export type Measurement = {
  brightness: number
  detail: number
  issues: string[]
  quality: number
  aspect: number
  redBias: number
  blueBias: number
  contrast: number
  grid: Float32Array
}

/** 分析缩略图。清晰度指标反映小尺度明暗变化，无法区分低纹理画面和脱焦。 */
export function measure(image: ImageData): Measurement | null {
  const { data, width, height } = image
  const gray = new Float32Array(width * height)
  const grid = new Float32Array(64)
  const counts = new Uint32Array(64)
  let total = 0,
    visible = 0,
    dark = 0,
    light = 0,
    redBias = 0,
    blueBias = 0
  for (let y = 0, i = 0; y < height; y++) {
    const row = Math.floor((8 * y) / height) * 8
    for (let x = 0; x < width; x++, i++) {
      const offset = i * 4
      if (!data[offset + 3]) {
        gray[i] = NaN
        continue
      }
      const r = data[offset],
        g = data[offset + 1],
        b = data[offset + 2]
      const level = 0.299 * r + 0.587 * g + 0.114 * b
      gray[i] = level
      total += level
      redBias += r - g
      blueBias += b - g
      visible++
      if (level <= 6) dark++
      if (level >= 249) light++
      const index = row + Math.floor((8 * x) / width)
      grid[index] += level
      counts[index]++
    }
  }
  if (!visible) return null
  const brightness = total / visible
  let variance = 0
  for (let i = 0; i < grid.length; i++) {
    grid[i] = counts[i] ? grid[i] / counts[i] - brightness : 0
    variance += grid[i] * grid[i]
  }
  const contrast = Math.sqrt(variance / grid.length)
  for (let i = 0; i < grid.length; i++) grid[i] /= Math.max(8, contrast)

  // 对极强边缘限幅，防止一条高反差直线主导整幅照片的评分。
  let energy = 0,
    n = 0
  for (let y = 1; y + 1 < height; y++) {
    for (let x = 1; x + 1 < width; x++) {
      const p = y * width + x
      const lap = 4 * gray[p] - gray[p - 1] - gray[p + 1] - gray[p - width] - gray[p + width]
      if (!Number.isFinite(lap)) continue
      energy += Math.min(48 * 48, lap * lap)
      n++
    }
  }
  const detail = Math.sqrt(energy / Math.max(1, n))
  const issues: string[] = []
  if (brightness < 55) issues.push('偏暗')
  else if (brightness > 207) issues.push('偏亮')
  if (dark / visible > 0.12) issues.push('暗部集中')
  if (light / visible > 0.12) issues.push('高光集中')
  if (detail < 4.5) issues.push('细节偏少')
  const quality = Math.min(detail, 32) - Math.abs(brightness - 128) * 0.09 - ((dark + light) / visible) * 48
  return {
    brightness,
    detail,
    quality,
    issues,
    aspect: width / height,
    contrast,
    grid,
    redBias: redBias / visible,
    blueBias: blueBias / visible,
  }
}

// 比较 8×8 明暗布局，允许同一场景略有曝光变化。只和每组首张匹配，避免链式误合并。
function similar(a: Measurement, b: Measurement) {
  if (
    Math.abs(a.aspect / b.aspect - 1) > 0.08 ||
    Math.abs(a.redBias - b.redBias) > 30 ||
    Math.abs(a.blueBias - b.blueBias) > 30 ||
    Math.abs(a.brightness - b.brightness) > 45 ||
    Math.abs(a.contrast - b.contrast) > Math.max(8, a.contrast, b.contrast) * 0.45
  )
    return false
  if (a.contrast < 5 && Math.abs(a.brightness - b.brightness) > 5) return false
  let distance = 0
  for (let i = 0; i < a.grid.length; i++) {
    distance += (a.grid[i] - b.grid[i]) ** 2
    if (distance > 0.36 * a.grid.length) return false
  }
  return true
}

/** 返回与输入顺序相同的筛查结果。相似组最多推荐一张，有问题的照片留待手动复核。 */
export function recommend(measurements: Array<Measurement | null>) {
  const results = measurements.map((stats) => ({ stats, group: 0, suggested: false }))
  const groups: { first: Measurement; members: number[] }[] = []
  measurements.forEach((stats, i) => {
    if (!stats) return
    const match = groups.find((g) => similar(g.first, stats))
    if (match) match.members.push(i)
    else groups.push({ first: stats, members: [i] })
  })
  let group = 0
  for (const { members } of groups) {
    if (members.length > 1) group++
    let best = -Infinity,
      winner = -1
    for (const index of members) {
      const entry = results[index]
      if (members.length > 1) entry.group = group
      if (entry.stats && !entry.stats.issues.length && entry.stats.quality > best) {
        best = entry.stats.quality
        winner = index
      }
    }
    if (winner >= 0) results[winner].suggested = true
  }
  return results
}
