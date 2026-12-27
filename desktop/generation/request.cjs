'use strict'
const { isUint8Array } = require('node:util/types')
const { required } = require('./catalog.cjs')

const integer = (n, lo, hi) => Number.isSafeInteger(n) && n >= lo && n <= hi
const validText = (v, max) =>
  typeof v === 'string' && v.length <= max && !/[\0-\x08\x0b\x0c\x0e-\x1f]/.test(v)
// A 1536-class latent, never a whole sensor frame. Keep this in sync with
// geometry.ts and qwen_worker.py, including the smaller third reference.
const dimensions = (w, h) => [w, h].every((n) => integer(n, 128, 2048) && n % 32 === 0) && w * h <= 2400000
const identifier = (s) => typeof s === 'string' && /^[a-z0-9-]{8,64}$/i.test(s)

// The bridge accepts a constrained sampling request only. In particular,
// never pass an imported graph, file path, model URL or script to the runner.
function validateRequest(input) {
  if (!input || !identifier(input.id) || input.provider !== 'qwen-image-2.1')
    throw Error('工作流版本或请求标识无效')
  const { id, variant, width, height, seed, prompt, negative, steps, cfg, compact, frames } = input
  required(variant)
  if (
    variant === undefined ||
    !dimensions(width, height) ||
    !integer(seed, 0, 4294967295) ||
    typeof compact !== 'boolean'
  )
    throw Error('模型、种子或生成画幅无效')
  if (!validText(prompt, 2600) || !prompt.trim() || !validText(negative, 700))
    throw Error('请填写有效的生成指令')
  if (
    !integer(steps, 4, 40) ||
    !Number.isFinite(cfg) ||
    cfg < 1 ||
    cfg > 6 ||
    ((variant === 'turbo' || variant === 'turbo4') && (steps !== 8 || cfg !== 1))
  )
    throw Error('采样参数不符合模型要求')
  if (!Array.isArray(frames) || frames.length > 3) throw Error('输入图片过多')
  const images = frames.map((f, i) => {
    if (
      !f ||
      !dimensions(f.width, f.height) ||
      !isUint8Array(f.rgba) ||
      f.rgba.byteLength !== f.width * f.height * 4 ||
      (i === 0 && (f.width !== width || f.height !== height))
    )
      throw Error('输入图尺寸或像素无效')
    return { width: f.width, height: f.height, rgba: f.rgba }
  })
  // Local replacement can add a small appearance reference. In that case
  // the other inputs must be an aligned source and a binary opacity guide.
  if (images.length === 3) {
    const [, guide, ref] = images
    if (guide.width !== width || guide.height !== height || ref.width * ref.height > 300000)
      throw Error('局部参考图或选区尺寸不合要求')
    const m = guide.rgba
    let selected = false
    for (let i = 0; i < m.length; i += 4) {
      const v = m[i]
      if ((v !== 0 && v !== 255) || m[i + 1] !== v || m[i + 2] !== v || m[i + 3] !== 255)
        throw Error('局部编辑需要黑白选区')
      if (v) selected = true
    }
    if (!selected) throw Error('请先选择局部编辑区域')
  }
  return {
    id,
    plan: { variant, width, height, seed, prompt: prompt.trim(), negative, steps, cfg, compact },
    frames: images,
  }
}

module.exports = { validateRequest }
