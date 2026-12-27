// A single colour ray can miss the hair hanging between two shoulders,
// or land on a fold in a curtain. For ambiguous pixels compare the cost of
// reaching *connected* foreground and background through the original image.
// Strong colour changes cost more than following a strand or fabric edge.
export function resolveSubjectEdges(
  { width: w, height: h, data }: ImageData,
  person: Uint8Array,
  primary: Uint8Array | undefined,
  alpha: Uint8Array,
) {
  const n = w * h
  const front = new Float32Array(n),
    back = new Float32Array(n)
  const loose = new Uint32Array(n)
  let count = 0
  for (let i = 0; i < n; i++) {
    const p = person[i],
      a = primary?.[i] ?? 0
    if (p >= 222 && alpha[i] >= 245) back[i] = Infinity
    else if (p <= 32 && a < 8 && alpha[i] <= 8) front[i] = Infinity
    else {
      front[i] = back[i] = Infinity
      loose[count++] = i
    }
  }
  if (!count) return

  function average(i: number, c: number) {
    const j = i * 4 + c
    if (i < w || i + w >= n || !(i % w) || i % w === w - 1) return data[j]
    return (data[j] * 2 + data[j + 4] + data[j - 4] + data[j + w * 4] + data[j - w * 4]) / 6
  }
  function step(i: number, j: number) {
    if (front[i] <= front[j] && back[i] <= back[j]) return
    let difference = 0
    for (let c = 0; c < 3; c++) difference += Math.abs(average(i, c) - average(j, c))
    const cost = 1 + Math.max(0, difference - 9) ** 2 / 24
    front[i] = Math.min(front[i], front[j] + cost)
    back[i] = Math.min(back[i], back[j] + cost)
  }
  for (let pass = 0; pass < 2; pass++) {
    for (let k = 0; k < count; k++) {
      const i = loose[k]
      if (i % w) step(i, i - 1)
      if (i >= w) step(i, i - w)
    }
    for (let k = count - 1; k >= 0; k--) {
      const i = loose[k]
      if ((i + 1) % w) step(i, i + 1)
      if (i + w < n) step(i, i + w)
    }
  }
  for (let k = 0; k < count; k++) {
    const i = loose[k],
      f = front[i],
      b = back[i]
    // A completely enclosed island has no path to the opposite label.
    // Keep infinity as evidence in that case, skipping only unlabeled frames.
    if (!Number.isFinite(f) && !Number.isFinite(b)) continue
    const a = primary?.[i] ?? 0
    // Keep a genuinely soft edge soft. Only override strong contradictions
    // in an otherwise connected area; never trim a confident fine matte.
    if (person[i] >= 40 && b > 1.8 * f + 3) {
      const support = Math.min(1, (b - 1.8 * f - 3) / (f + 5))
      alpha[i] = Math.round(alpha[i] + support * (255 - alpha[i]))
    } else if (a < 220 && person[i] <= 90 && f > 1.8 * b + 3) {
      const support = Math.min(1, (f - 1.8 * b - 3) / (b + 5))
      alpha[i] = Math.round(alpha[i] * (1 - support))
    }
  }
}
