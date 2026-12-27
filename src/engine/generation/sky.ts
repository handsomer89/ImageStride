// Conservative sky proposal. A colour is evidence only in a sizeable region
// connected to the top of the frame. No new pixels are added by feathering.
const blue = 1,
  cloud = 2,
  sunset = 3,
  dusk = 4
const visited = 128,
  accepted = 255

function colour(r: number, g: number, b: number) {
  const span = b - r
  if (b >= 133 && g >= 72 && span >= 32 && g - r >= span * 0.23 && b - g >= span * 0.1)
    return span >= 0.21 * b ? blue : cloud
  if (
    r >= 124 &&
    g >= 133 &&
    b >= 145 &&
    Math.max(r, g, b) - Math.min(r, g, b) < 39 &&
    b >= r - 12 &&
    g >= r - 9
  )
    return cloud
  if (r >= 155 && g >= 66 && r - g >= 7 && r - b >= 23 && g >= b - 21) return sunset
  if (r >= 68 && g >= 50 && b >= 103 && r >= g - 25 && b >= g - 9) return dusk
  return 0
}

// A warm wall or a face alone should never be enough to propose a sunset.
// Require a broad, smooth vertical transition into vivid peach or orange.
function classify(input: ImageData, person: Uint8Array | undefined, classes: Uint8Array) {
  const { width: w, height: h, data: d } = input
  let start = -1,
    first = 0,
    last = 0,
    warmEnd = 0,
    end = w * h,
    hasBlue = false
  const step = Math.min(18, Math.max(5, Math.round(h * 0.012)))
  for (let y = 0, i = 0; y < h; y++) {
    let horizontal = 0,
      fading = 0,
      warm = 0,
      left = w,
      right = 0,
      chroma = 0
    for (let x = 0; x < w; x++, i++) {
      const p = i * 4
      if (d[p + 3] < 128 || (person && person[i] >= 150)) continue
      const r = d[p],
        g = d[p + 1],
        b = d[p + 2]
      const kind = colour(r, g, b)
      if (!kind) continue
      classes[i] = kind
      if (kind === blue && y < h * 0.19) hasBlue = true
      if (kind === sunset) {
        warm++
        left = Math.min(left, x)
        right = x
        chroma += r - b
      }
      // A long horizontal change in colour or brightness is often the
      // horizon over a lake. Stop before connecting a reflected blue region.
      if (y > 0 && classes[i - w]) {
        const q = p - w * 4
        if (Math.abs(g - d[q + 1]) > 20 || Math.abs(b - r - (d[q + 2] - d[q])) > 27) horizontal++
      }
      // Check a wider band as well when the waterline is out of focus.
      if (kind <= cloud && y >= step && classes[i - step * w] && classes[i - step * w] <= cloud) {
        const q = p - step * w * 4
        if (d[q + 1] - g > 14 && (d[q] - r > 12 || d[q + 2] - b > 12)) fading++
      }
    }
    if (y > h * 0.09 && horizontal > w * 0.38) {
      end = y * w
      break
    }
    if (y > h * 0.12 && fading > w * 0.44) {
      end = (y - step + 1) * w
      break
    }
    if (warm < w * 0.48 || right - left < w * 0.68) {
      start = -1
      continue
    }
    const average = chroma / warm
    if (start < 0 || Math.abs(average - last) > 18) {
      first = average
      start = y
    }
    last = average
    if (
      start < h * 0.47 &&
      y - start >= h * 0.07 &&
      Math.max(first, last) > 70 &&
      Math.abs(last - first) > 24
    )
      warmEnd = y + 1
  }
  if (!hasBlue && !warmEnd) return 0
  for (let i = warmEnd * w; i < end; i++) if (classes[i] >= sunset) classes[i] = 0
  return end
}

function grow(input: ImageData, classes: Uint8Array, end: number) {
  const { width: w, height: h, data: d } = input
  const queue = new Int32Array(end)
  let tail = 0
  function append(from: number, next: number) {
    const kind = classes[next]
    if (!kind || kind >= visited) return
    const p = 4 * from,
      q = 4 * next
    // Preserve object edges. Allow a hard white cloud against clear blue
    // near the top, but do not jump into a bright building at the horizon.
    if (
      Math.abs(d[p] - d[q]) > 48 ||
      Math.abs(d[p + 1] - d[q + 1]) > 40 ||
      Math.abs(d[p + 2] - d[q + 2]) > 42
    ) {
      const previous = classes[from] & 127
      if (
        next > w * h * 0.32 ||
        !((kind === blue && previous === cloud) || (kind === cloud && previous === blue))
      )
        return
    }
    classes[next] = kind | visited
    queue[tail++] = next
  }
  for (let x = 0; x < w; x++) {
    if (!classes[x] || classes[x] >= visited) continue
    tail = 0
    append(x, x)
    let top = 0,
      anchors = 0,
      deepest = 0,
      lo = w,
      hi = 0
    for (let j = 0; j < tail; j++) {
      const i = queue[j],
        col = i % w
      const kind = classes[i] & 127
      if (i < w) top++
      if ((kind === blue && i < w * h * 0.19) || kind === sunset) anchors++
      deepest = Math.max(deepest, i)
      lo = Math.min(lo, col)
      hi = Math.max(hi, col)
      if (col > 0) append(i, i - 1)
      if (col + 1 < w) append(i, i + 1)
      if (i >= w) append(i, i - w)
      if (i + w < end) append(i, i + w)
    }
    if (
      top < w * 0.025 ||
      hi - lo < w * 0.12 ||
      tail < w * h * 0.009 ||
      anchors < Math.max(w * h * 0.003, tail * 0.065) ||
      deepest >= w * h * 0.92
    )
      continue
    for (let j = 0; j < tail; j++) classes[queue[j]] = accepted
  }
}

// Inward softness keeps boundaries out of foreground pixels. Thin bright or
// dark lines can be flyaway hair or cables crossing a pale cloud.
function coverage(d: Uint8ClampedArray, p: number, step: number) {
  const center = d[p + 1],
    a = d[p + 1 - step] - center,
    b = d[p + 1 + step] - center
  return a * b > 0 ? Math.min(Math.abs(a), Math.abs(b)) : 0
}

// A wisp can enclose a gap that the flood fill cannot enter. Only reconsider
// uncertain pixels of the person matte, next to already connected, clear sky.
// Use the ORIGINAL connected set as evidence so this cannot creep into the
// foreground, and keep the full protection supplied by the person matte.
function refineGaps(
  input: ImageData,
  person: Uint8Array,
  classes: Uint8Array,
  alpha: Uint8Array,
  end: number,
) {
  const { width, height, data } = input
  const reach = Math.max(4, Math.min(128, Math.round(Math.max(width, height) / 12)))
  for (let i = 0; i < end; i++) {
    if (person[i] >= 248 || alpha[i] >= 255 - person[i]) continue
    const p = 4 * i
    const r = data[p],
      g = data[p + 1],
      b = data[p + 2]
    if (data[p + 3] !== 255 || g < 72 || b < 96 || b < g + 3) continue
    const pale = b - r >= 6 && g >= 126 && g >= r - 5
    if (!pale && (b - r < 23 || g < r + 7)) continue
    if (person[i] < 4 && (classes[i] & 127) !== cloud && (classes[i] & 127) !== blue) continue
    const x = i % width,
      y = Math.floor(i / width)
    let evidence = 0
    for (let radius = 2; radius <= reach && evidence < 0.98; radius *= 2) {
      for (let v = y - radius; v <= y + radius; v += radius) {
        if (v < 0 || v >= height) continue
        for (let u = x - radius; u <= x + radius; u += radius) {
          if (u < 0 || u >= width) continue
          const j = v * width + u
          if (classes[j] !== accepted || person[j] > 15) continue
          const q = 4 * j
          const R = data[q],
            G = data[q + 1],
            B = data[q + 2]
          if (G < R || B < G || G < 72) continue
          // Backlit strands often cross a pale cloud where saturation is low.
          // Match it at the same height or below: never reach down from the sky
          // into a similarly coloured reflection, shirt or distant hillside.
          if (pale && v >= y && B - R >= 8 && B - R < 60) {
            const error = Math.max(Math.abs(r - R), Math.abs(g - G), Math.abs(b - B))
            evidence = Math.max(evidence, Math.min(1, (36 - error) / 21, (b - r - 4) / 14))
          }
          if (B - R < 36 || (v < y && radius > reach * 0.25)) continue
          // A partially obscured patch should be consistent with the local
          // sky mixed with a dark strand. Reject saturated blue accessories.
          const t = Math.max(0, Math.min(1, (g - 35) / (G - 35)))
          const residual = Math.max(Math.abs(r - 35 - t * (R - 35)), Math.abs(b - 35 - t * (B - 35)))
          evidence = Math.max(evidence, Math.min(1, (31 - residual) / 16, (b - r) / 42, t * 2))
        }
      }
    }
    alpha[i] = Math.max(alpha[i], Math.round(evidence * (255 - person[i])))
  }
}

export function skyAlpha(input: ImageData, person?: Uint8Array): Uint8Array {
  const { width: w, height: h, data: d } = input
  const n = w * h
  if (d.length !== 4 * n || (person && person.length !== n)) throw Error('天空选区与人物保护尺寸不匹配')
  const alpha = new Uint8Array(n)
  if (w < 8 || h < 8) return alpha
  const classes = new Uint8Array(n)
  const end = classify(input, person, classes)
  if (!end) return alpha
  grow(input, classes, end)
  for (let i = 0; i < end; i++) {
    if (classes[i] !== accepted) continue
    const p = i * 4,
      x = i % w
    const across = x > 0 && x + 1 < w
    const down = i >= w && i + w < n
    const spike = Math.max(across ? coverage(d, p, 4) : 0, down ? coverage(d, p, w * 4) : 0)
    if (spike >= 28) continue
    const edge =
      (x > 0 && classes[i - 1] !== accepted) ||
      (x + 1 < w && classes[i + 1] !== accepted) ||
      (i >= w && classes[i - w] !== accepted) ||
      (i + w < n && classes[i + w] !== accepted)
    const opacity = Math.min(d[p + 3], 255 - (person?.[i] ?? 0))
    alpha[i] = Math.round(opacity * (edge ? 0.42 : 1) * Math.min(1, (28 - spike) / 18))
  }
  if (person) refineGaps(input, person, classes, alpha, end)
  return alpha
}
