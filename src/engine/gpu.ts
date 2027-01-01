import { linearCurves, type Curves } from './curves'
import { lumaCurve, isLumaIdentity } from './luma'
import { defaults, colorGains, tonalDelta, type Adjustments } from './imaging'
import { buildTable, type Mixer } from './mixer'
import type { Edit } from '../core/model'
import { noiseParams, sharpParams, hasNoise, hasMicro, type DevelopSettings } from './develop/settings'
import { blotchRadius } from './develop/chroma'
import denoiseShader from './shaders/denoise.frag?raw'
import chromaRowsShader from './shaders/chromaRows.frag?raw'
import chromaShader from './shaders/chroma.frag?raw'
import microShader from './shaders/micro.frag?raw'
import { portraitPass } from './portrait/gpuWarp'
import { previewTrace } from './portrait/previewMesh'
import { portraitBytes } from './portrait/warpBase'
import warpVertex from './shaders/warp.vert?raw'
import warpFragment from './shaders/warp.frag?raw'
import adjustShader from './shaders/adjust.frag?raw'
import skinShader from './shaders/skin.frag?raw'
import finishShader from './finishing/final.frag?raw'
import { hasFinish, type FinishSettings } from './finishing/settings'
import { finishTables, rows as finishRows } from './finishing/tables'

type GL = WebGL2RenderingContext
type Info = { renderer: string; available: boolean; reason: string; frames: number }
const status: Info = { renderer: '', available: false, reason: '', frames: 0 }
const tile = 2048
const chromaBand = 256
function blotchAmount(v: DevelopSettings) {
  const value = v.blotches ?? 0
  return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) / 100 : 0
}
const vertex = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(2.0 * p - 1.0, 0.0, 1.0);
}`

// 复用 CPU 的查表和舍入精度。第一行 RGB 为曝光增益，其后 12 行为 HSL，
// 16 行的 alpha 通道保存 4096 个调色偏移值。
function curves(a: Adjustments, mixer?: Mixer, softExposure?: boolean, graph?: Curves) {
  const { red, green, blue } = colorGains(a, softExposure)
  const tone = tonalDelta(a)
  const table = new Float32Array(256 * 16 * 4)
  for (let i = 0; i < 256; i++) {
    table[i * 4] = red[i]
    table[i * 4 + 1] = green[i]
    table[i * 4 + 2] = blue[i]
  }
  if (mixer) {
    const hsl = buildTable(mixer)
    for (let i = 0, j = 1024; i < hsl.length; i += 3, j += 4) {
      table[j] = hsl[i]
      table[j + 1] = hsl[i + 1]
      table[j + 2] = hsl[i + 2]
    }
  }
  // Row 13 is free after the mixer rows. Decode the composed RGB curves
  // into linear values here, before the Luma stage in the shader.
  if (graph) {
    const tables = linearCurves(graph)
    for (let c = 0; c < 3; c++)
      for (let i = 0; i < 256; i++) table[13 * 1024 + i * 4 + c] = tables[c][i]
  }
  for (let i = 0; i < tone.length; i++) table[i * 4 + 3] = tone[i]
  return table
}

function program(gl: GL, fragment: string, source = vertex) {
  const p = gl.createProgram()
  if (!p) throw new Error('无法创建着色程序')
  for (const [kind, code] of [
    [gl.VERTEX_SHADER, source],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(kind)
    if (!shader) {
      gl.deleteProgram(p)
      throw new Error('无法创建着色器')
    }
    gl.shaderSource(shader, code)
    gl.compileShader(shader)
    gl.attachShader(p, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(p)
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    const logs = gl
      .getAttachedShaders(p)
      ?.map((s) => gl.getShaderInfoLog(s))
      .join('\n')
    const reason = logs || gl.getProgramInfoLog(p) || '着色程序链接失败'
    gl.deleteProgram(p)
    throw new Error(reason)
  }
  const bindings = new Map<string, WebGLUniformLocation | null>()
  function uniform(name: string) {
    if (!bindings.has(name)) bindings.set(name, gl.getUniformLocation(p, name))
    return bindings.get(name)!
  }
  return { uniform, use: () => gl.useProgram(p), dispose: () => gl.deleteProgram(p) }
}

function check(gl: GL) {
  if (gl.isContextLost()) throw new Error('显卡上下文已丢失')
  const error = gl.getError()
  if (error !== gl.NO_ERROR) throw new Error('WebGL 处理失败 (0x' + error.toString(16) + ')')
}

function createRenderer(gl: GL) {
  const floats = !!gl.getExtension('EXT_color_buffer_float')
  const adjust = program(gl, adjustShader)
  const horizontal = program(gl, skinShader)
  gl.disable(gl.DITHER)
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
  gl.pixelStorei(gl.PACK_ALIGNMENT, 1)

  function texture(unit: number, internal: number, format: number, type: number) {
    const handle = gl.createTexture()
    if (!handle) throw new Error('无法分配图像纹理')
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(gl.TEXTURE_2D, handle)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    let width = 0,
      height = 0
    function reserve(w: number, h: number) {
      if (w <= width && h <= height) return
      width = Math.max(width, w)
      height = Math.max(height, h)
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.texImage2D(gl.TEXTURE_2D, 0, internal, width, height, 0, format, type, null)
    }
    function upload(w: number, h: number, pixels: ArrayBufferView, stride: number, offset = 0) {
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, stride)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, format, type, pixels, offset)
    }
    reserve(1, 1)
    return { reserve, upload, handle, unit }
  }

  function framebuffer(...attachments: WebGLTexture[]) {
    const fbo = gl.createFramebuffer()
    if (!fbo) throw new Error('无法分配帧缓冲区')
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.drawBuffers(
      attachments.map((attachment, i) => {
        const id = gl.COLOR_ATTACHMENT0 + i
        gl.framebufferTexture2D(gl.FRAMEBUFFER, id, gl.TEXTURE_2D, attachment, 0)
        return id
      }),
    )
    return () => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
        throw new Error('帧缓冲区不完整')
    }
  }

  const original = texture(0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE)
  const lookup = texture(1, gl.RGBA32F, gl.RGBA, gl.FLOAT)
  const totals = texture(2, gl.RGBA32F, gl.RGBA, gl.FLOAT)
  const weights = texture(3, gl.R32F, gl.RED, gl.FLOAT)
  const noise = texture(4, gl.R16I, gl.RED_INTEGER, gl.SHORT)
  const output = texture(5, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE)
  const luma = texture(9, gl.R32F, gl.RED, gl.FLOAT)
  let uploaded: Float32Array | undefined
  const skinTarget = framebuffer(totals.handle, weights.handle)
  const target = framebuffer(output.handle)
  const u = adjust.uniform
  adjust.use()
  gl.uniform1i(u('original'), original.unit)
  gl.uniform1i(u('curves'), lookup.unit)
  gl.uniform1i(u('lumaGraph'), luma.unit)
  gl.uniform1i(u('rowTotals'), totals.unit)
  gl.uniform1i(u('rowWeight'), weights.unit)
  gl.uniform1i(u('noiseField'), noise.unit)
  lookup.reserve(256, 16)
  check(gl)

  function render(source: ImageData, edit: Edit, a: Adjustments, mixer?: Mixer, domain?: import('./nativeWindow').Domain) {
    const { width, height } = source
    const people = edit.individuals ?? []
    const spatial = a.smooth || a.even || people.some((p) => p.smooth || p.even)
    const radius = spatial ? Math.max(2, Math.round(Math.max(width, height) / 300)) : 0
    if (people.length > 32 || radius > 64 || width * height > 128_000_000) {
      status.reason = '图像尺寸或人像数量超过 GPU 处理上限，本帧由 CPU 渲染'
      return null
    }
    if (spatial && !floats) {
      status.reason = '设备缺少浮点渲染支持，本帧由 CPU 渲染'
      return null
    }
    const pad = Math.max(radius, a.sharpness ? 1 : 0)
    const w = Math.min(width, tile),
      h = Math.min(height, tile)
    const tw = Math.min(width, w + 2 * pad),
      th = Math.min(height, h + 2 * pad)
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0)
    original.reserve(tw, th)
    output.reserve(w, h)
    if (radius) {
      totals.reserve(tw, th)
      weights.reserve(tw, th)
    }
    if (a.grain) noise.reserve(w, h)
    const tone = lumaCurve(edit.curves?.luma)
    if (tone && tone !== uploaded) {
      luma.reserve(256, 256)
      luma.upload(256, 256, tone, 256)
      uploaded = tone
    }
    lookup.upload(256, 16, curves(a, mixer, edit.softExposure, tone ? edit.curves : undefined), 256)
    adjust.use()
    gl.uniform1i(u('useLuma'), tone ? 1 : 0)
    gl.uniform2i(u('fullSize'), domain?.width ?? width, domain?.height ?? height)
    gl.uniform1i(u('radius'), radius)
    gl.uniform1i(u('people'), people.length)
    gl.uniform1i(u('usePortrait'), a.brighten || radius || people.length ? 1 : 0)
    gl.uniform1i(u('useMixer'), mixer ? 1 : 0)
    gl.uniform3f(u('skin'), a.smooth, a.even, a.brighten)
    if (people.length) {
      gl.uniform4fv(
        u('faces[0]'),
        people.flatMap((p) => [p.x * width, p.y * height, p.size * width * 0.61, p.size * width * 0.74]),
      )
      gl.uniform3fv(
        u('overrides[0]'),
        people.flatMap((p) => [p.smooth, p.even, p.brighten]),
      )
    }
    gl.uniform1f(u('saturation'), 1 + a.saturation / 100)
    gl.uniform1f(u('vibrance'), a.vibrance / 100)
    gl.uniform1f(u('sharpening'), a.sharpness * 0.018)
    gl.uniform1f(u('vignette'), a.vignette * 0.0065)
    gl.uniform1f(u('grain'), a.grain * 0.0012)
    check(gl)

    const src = new Uint8Array(source.data.buffer, source.data.byteOffset, source.data.byteLength)
    const result = new ImageData(width, height)
    const dst = new Uint8Array(result.data.buffer)
    gl.pixelStorei(gl.PACK_ROW_LENGTH, width)
    // 和 CPU 使用相同的顺序随机数，透明像素不消耗随机数。只暂存一条图像带。
    let seed = 0x7a61bcd
    const field = a.grain ? new Int16Array(width * h) : null
    for (let y = 0; y < height; y += tile) {
      const rows = Math.min(tile, height - y)
      if (field) {
        for (let i = 0; i < width * rows; i++) {
          if (!src[(y * width + i) * 4 + 3]) continue
          seed ^= seed << 13
          seed ^= seed >>> 17
          seed ^= seed << 5
          field[i] = (seed & 255) - ((seed >>> 8) & 255)
        }
      }
      for (let x = 0; x < width; x += tile) {
        // 输入块含邻域边界，仅读回中心区域，避免锐化和磨皮的分块接缝。
        const cols = Math.min(tile, width - x)
        const left = Math.max(0, x - pad),
          top = Math.max(0, y - pad)
        const sw = Math.min(width, x + cols + pad) - left,
          sh = Math.min(height, y + rows + pad) - top
        original.upload(sw, sh, src, width, 4 * (top * width + left))
        if (field) noise.upload(cols, rows, field, width, x)
        if (radius) {
          skinTarget()
          horizontal.use()
          gl.uniform2i(horizontal.uniform('extent'), sw, sh)
          gl.uniform1i(horizontal.uniform('radius'), radius)
          gl.viewport(0, 0, sw, sh)
          gl.drawArrays(gl.TRIANGLES, 0, 3)
          adjust.use()
        }
        target()
        gl.uniform2i(u('extent'), sw, sh)
        gl.uniform2i(u('inset'), x - left, y - top)
        gl.uniform2i(u('origin'), x + (domain?.x ?? 0), y + (domain?.y ?? 0))
        gl.viewport(0, 0, cols, rows)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        gl.readPixels(0, 0, cols, rows, gl.RGBA, gl.UNSIGNED_BYTE, dst, 4 * (y * width + x))
        check(gl)
      }
    }
    return result
  }
  let clean: ReturnType<typeof program> | undefined, enhance: ReturnType<typeof program> | undefined
  let intermediate: ReturnType<typeof texture> | undefined
  let buffer: ReturnType<typeof framebuffer> | undefined

  // Two RGBA32I attachments cover a short strip plus the 12-row halos.
  // At most 2114 × 280 × 32 bytes (18.1 MiB) of extra moment storage,
  // independent of photo size. No full-tile float targets or CPU readback
  // between passes. Devices without integer MRT retain the other GPU paths.
  function createChroma() {
    if (
      gl.getParameter(gl.MAX_DRAW_BUFFERS) < 2 ||
      gl.getParameter(gl.MAX_COLOR_ATTACHMENTS) < 2 ||
      gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) < 9
    )
      throw Error('设备缺少彩斑处理需要的渲染附件或纹理单元')
    const rows = program(gl, chromaRowsShader)
    const resolve = program(gl, chromaShader)
    const sums = texture(7, gl.RGBA32I, gl.RGBA_INTEGER, gl.INT)
    const products = texture(8, gl.RGBA32I, gl.RGBA_INTEGER, gl.INT)
    const statistics = framebuffer(sums.handle, products.handle)
    const reuseInput = framebuffer(original.handle)
    function prepare(w: number, h: number, source: number, amount: number) {
      const lines = Math.min(h, chromaBand + 2 * blotchRadius)
      sums.reserve(w, lines)
      products.reserve(w, lines)
      rows.use()
      gl.uniform1i(rows.uniform('pixels'), source)
      gl.uniform1i(rows.uniform('reach'), blotchRadius)
      resolve.use()
      gl.uniform1i(resolve.uniform('pixels'), source)
      gl.uniform1i(resolve.uniform('sums'), sums.unit)
      gl.uniform1i(resolve.uniform('products'), products.unit)
      gl.uniform1i(resolve.uniform('reach'), blotchRadius)
      gl.uniform1f(resolve.uniform('gain'), amount * (1.6 - 0.72 * amount))
      check(gl)
    }
    function draw(
      sw: number,
      sh: number,
      cols: number,
      height: number,
      dx: number,
      dy: number,
      destination: () => void,
    ) {
      rows.use()
      gl.uniform2i(rows.uniform('extent'), sw, sh)
      resolve.use()
      gl.uniform2i(resolve.uniform('extent'), sw, sh)
      gl.uniform2i(resolve.uniform('inset'), dx, dy)
      for (let y = 0; y < height; y += chromaBand) {
        const count = Math.min(chromaBand, height - y)
        const first = Math.max(0, y + dy - blotchRadius)
        const stop = Math.min(sh, y + dy + count + blotchRadius)
        statistics()
        rows.use()
        gl.uniform1i(rows.uniform('firstRow'), first)
        gl.viewport(0, 0, sw, stop - first)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        destination()
        resolve.use()
        gl.uniform1i(resolve.uniform('firstRow'), first)
        gl.viewport(0, y, cols, count)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      }
      check(gl)
    }
    return { prepare, draw, reuseInput }
  }
  let chroma: ReturnType<typeof createChroma> | undefined
  let chromaError = ''
  function rejectChroma(error: unknown) {
    chromaError = '彩斑处理已回退 CPU。' + (error instanceof Error ? error.message : '显卡不支持该功能')
    status.reason = chromaError
    // An incomplete optional target must not poison a later colour pass.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    for (let i = 0; i < 8 && gl.getError() !== gl.NO_ERROR; i++) {
      /* clear remaining flags */
    }
  }

  // Run the detail passes before tonal edits. Read only the tile interior and
  // keep noise-filtered overlap on the device for the sharpening pass.
  function develop(input: ImageData, v: DevelopSettings, edges: boolean) {
    const amount = blotchAmount(v)
    const denoise = hasNoise(v),
      blotches = amount > 0,
      sharp = hasMicro(v) || edges
    if (!denoise && !blotches && !sharp) return input
    if (blotches && chromaError) {
      status.reason = chromaError
      return null
    }
    const { width, height } = input
    if (width * height > 128000000) return null
    const n = noiseParams(v),
      s = sharpParams(v)
    const pad =
      (denoise ? n.step : 0) +
      (blotches ? blotchRadius : 0) +
      (sharp ? (v.clarity ? 16 : v.brightDetail ? 12 : v.texture ? 4 : 3) : 0)
    const w = Math.min(tile, width),
      h = Math.min(tile, height)
    const tw = Math.min(width, w + pad * 2),
      th = Math.min(height, h + pad * 2)
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0)
    original.reserve(tw, th)
    output.reserve(w, h)
    const afterNoise = blotches || sharp
    if ((denoise && afterNoise) || (blotches && sharp)) {
      intermediate ??= texture(6, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE)
      intermediate.reserve(tw, th)
      buffer ??= framebuffer(intermediate.handle)
    }
    if (denoise) {
      clean ??= program(gl, denoiseShader)
      clean.use()
      gl.uniform1i(clean.uniform('pixels'), original.unit)
      gl.uniform4f(clean.uniform('gains'), n.luma, n.chroma, n.invY, n.invC)
      gl.uniform3f(clean.uniform('tuning'), n.contrast, n.step, n.smooth)
    }
    if (blotches) {
      chroma ??= createChroma()
      chroma.prepare(tw, th, denoise ? intermediate!.unit : original.unit, amount)
    }
    if (sharp) {
      enhance ??= program(gl, microShader)
      enhance.use()
      // One preceding pass writes to intermediate. Two write back into the
      // original texture, whose uploaded bytes have already been consumed.
      gl.uniform1i(enhance.uniform('pixels'), denoise !== blotches ? intermediate!.unit : original.unit)
      gl.uniform4f(enhance.uniform('sharpen'), s.gain, s.detail, s.mask, s.radiusScale)
      gl.uniform2f(enhance.uniform('radius'), s.radius2, s.radius3)
      gl.uniform3f(enhance.uniform('presence'), s.texture, s.clarity, s.dehaze)
      gl.uniform1f(enhance.uniform('brightDetail'), s.brightDetail)
      gl.uniform1i(enhance.uniform('edges'), edges ? 1 : 0)
    }
    const src = new Uint8Array(input.data.buffer, input.data.byteOffset, input.data.byteLength)
    const result = new ImageData(width, height),
      dst = new Uint8Array(result.data.buffer)
    gl.pixelStorei(gl.PACK_ROW_LENGTH, width)
    for (let y = 0; y < height; y += tile)
      for (let x = 0; x < width; x += tile) {
        const cols = Math.min(tile, width - x),
          rows = Math.min(tile, height - y)
        const left = Math.max(0, x - pad),
          top = Math.max(0, y - pad)
        const sw = Math.min(width, x + cols + pad) - left,
          sh = Math.min(height, y + rows + pad) - top
        original.upload(sw, sh, src, width, 4 * (top * width + left))
        if (denoise) {
          if (afterNoise) buffer!()
          else target()
          clean!.use()
          gl.uniform2i(clean!.uniform('extent'), sw, sh)
          gl.uniform2i(clean!.uniform('inset'), afterNoise ? 0 : x - left, afterNoise ? 0 : y - top)
          gl.viewport(0, 0, afterNoise ? sw : cols, afterNoise ? sh : rows)
          gl.drawArrays(gl.TRIANGLES, 0, 3)
          check(gl)
        }
        if (blotches) {
          if (sharp) chroma!.draw(sw, sh, sw, sh, 0, 0, denoise ? chroma!.reuseInput : buffer!)
          else chroma!.draw(sw, sh, cols, rows, x - left, y - top, target)
        }
        if (sharp) {
          target()
          enhance!.use()
          gl.uniform2i(enhance!.uniform('extent'), sw, sh)
          gl.uniform2i(enhance!.uniform('inset'), x - left, y - top)
          gl.viewport(0, 0, cols, rows)
          gl.drawArrays(gl.TRIANGLES, 0, 3)
        }
        gl.readPixels(0, 0, cols, rows, gl.RGBA, gl.UNSIGNED_BYTE, dst, 4 * (y * width + x))
        check(gl)
      }
    return result
  }
  let finalPass: ReturnType<typeof program> | undefined
  function finish(input: ImageData, v: FinishSettings) {
    const { width, height } = input
    if (width * height > 128_000_000) return null
    finalPass ??= program(gl, finishShader)
    const { uniform } = finalPass
    finalPass.use()
    const cfg = finishTables(v)
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0)
    lookup.reserve(256, finishRows)
    lookup.upload(256, finishRows, cfg.data, 256)
    original.reserve(Math.min(tile, width), Math.min(tile, height))
    output.reserve(Math.min(tile, width), Math.min(tile, height))
    gl.uniform1i(uniform('pixels'), original.unit)
    gl.uniform1i(uniform('tables'), lookup.unit)
    gl.uniformMatrix3fv(uniform('primaryMatrix'), false, cfg.matrix)
    gl.uniform3fv(uniform('ink[0]'), cfg.ink)
    gl.uniform1i(uniform('usePrimary'), +cfg.primary)
    gl.uniform1i(uniform('useSelective'), +cfg.selective)
    gl.uniform1i(uniform('useGrade'), +cfg.grade)
    gl.uniform1i(uniform('useGain'), +cfg.after)
    gl.uniform1i(uniform('useTone'), +cfg.tone)
    gl.uniform1i(uniform('relativeMode'), +cfg.relative)
    gl.uniform3f(uniform('tuning'), cfg.mix, cfg.saturation, cfg.vibrance)
    target()
    const src = new Uint8Array(input.data.buffer, input.data.byteOffset, input.data.byteLength)
    const result = new ImageData(width, height)
    const dst = new Uint8Array(result.data.buffer)
    gl.pixelStorei(gl.PACK_ROW_LENGTH, width)
    for (let y = 0; y < height; y += tile)
      for (let x = 0; x < width; x += tile) {
        const cols = Math.min(tile, width - x),
          lines = Math.min(tile, height - y)
        const offset = (y * width + x) * 4
        original.upload(cols, lines, src, width, offset)
        gl.viewport(0, 0, cols, lines)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        gl.readPixels(0, 0, cols, lines, gl.RGBA, gl.UNSIGNED_BYTE, dst, offset)
        check(gl)
      }
    return result
  }
  return { gl, render, develop, finish, rejectChroma }
}

let renderer: ReturnType<typeof createRenderer> | null | undefined

function disable(error: unknown) {
  status.available = false
  status.reason = error instanceof Error ? error.message : 'GPU 不可用'
  renderer = null
  context = undefined
}

// A shape-only worker needs the hardware check, but no colour shaders or
// tile buffers. Share the same context when a colour pass is also needed.
let context: GL | undefined
function graphics() {
  const current = renderer?.gl ?? context
  if (current?.isContextLost()) disable(new Error('显卡上下文已丢失'))
  if (renderer === null) return
  if (current) return current
  try {
    const canvas =
      typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas')
    const gl = canvas.getContext('webgl2', {
      powerPreference: 'high-performance',
      depth: false,
      stencil: false,
      antialias: false,
      failIfMajorPerformanceCaveat: true,
    }) as GL | null
    if (!gl) throw new Error('设备不支持硬件 WebGL 2')
    const info = gl.getExtension('WEBGL_debug_renderer_info')
    if (!info) throw new Error('无法确认硬件渲染设备')
    status.renderer = gl.getParameter(info.UNMASKED_RENDERER_WEBGL)
    if (
      !status.renderer ||
      /swiftshader|llvmpipe|softpipe|warp\b|software|basic render|lavapipe/i.test(status.renderer)
    )
      throw new Error('当前为软件渲染，使用 CPU')
    if (gl.getParameter(gl.MAX_TEXTURE_SIZE) < tile + 128) throw new Error('GPU 纹理尺寸不足')
    context = gl
    return gl
  } catch (error) {
    disable(error)
  }
}

function initialize() {
  const gl = graphics()
  if (!gl || renderer) return renderer
  try {
    renderer = createRenderer(gl)
    status.available = true
  } catch (error) {
    disable(error)
  }
  return renderer
}

/** 没有调色时直接返回原图。null 表示调用方须将本次处理完整回退到 CPU。 */
export function gpuProcess(source: ImageData, edit: Edit, domain?: import('./nativeWindow').Domain): ImageData | null {
  const a = { ...defaults, ...edit.values }
  const mixer = edit.mixer?.some((m) => m && (m.hue || m.sat || m.lum)) ? edit.mixer : undefined
  if (!Object.values(a).some(Boolean) && !edit.individuals?.length && !mixer && isLumaIdentity(edit.curves?.luma)) return source
  const device = initialize()
  if (!device) return null
  try {
    const result = device.render(source, edit, a, mixer, domain)
    if (result) {
      status.frames++
      status.reason = ''
    }
    return result
  } catch (error) {
    disable(error)
    return null
  }
}

export function gpuDevelop(input: ImageData, v: DevelopSettings, edges = false): ImageData | null {
  if (!edges && !hasNoise(v) && !hasMicro(v) && !blotchAmount(v)) return input
  const device = initialize()
  if (!device) return null
  try {
    const result = device.develop(input, v, edges)
    if (result) {
      status.frames++
      status.reason = ''
    }
    return result
  } catch (error) {
    if (blotchAmount(v) && !device.gl.isContextLost()) device.rejectChroma(error)
    else disable(error)
    return null
  }
}
export function gpuFinish(input: ImageData, v: FinishSettings): ImageData | null {
  if (!hasFinish(v)) return input
  const device = initialize()
  if (!device) return null
  try {
    const result = device.finish(input, v)
    if (result) {
      status.frames++
      status.reason = ''
    }
    return result
  } catch (error) {
    disable(error)
    return null
  }
}

let warp: ReturnType<typeof portraitPass> | undefined
let warpFailed = false

export function releasePortrait() {
  warp?.dispose()
  warp = undefined
}

// Called only by the private draft worker. The worker owns the immutable
// plate and replaces it on upstream changes. Never read the texture back.
export function gpuPortrait(input: ImageData, edit: Edit, budget: number): ImageBitmap | null {
  const { width, height } = input
  if (warp && warp.source !== input) releasePortrait()
  if (!(budget >= portraitBytes(input)) || !edit.portrait || edit.warps.length ||
    edit.spots.length || edit.healing?.length || edit.finish || edit.background) {
    releasePortrait()
    return null
  }
  if (warpFailed || typeof OffscreenCanvas === 'undefined') return null
  try {
    const trace = previewTrace(input, edit)
    if (!trace) return null
    const gl = graphics()
    if (warp && warp.gl !== gl) releasePortrait()
    if (!gl || !(gl.canvas instanceof OffscreenCanvas)) return null
    const canvas = gl.canvas
    if (!warp) {
      if (Math.max(width, height) > gl.getParameter(gl.MAX_TEXTURE_SIZE)) return null
      // The CPU sampler handles premultiplied transparency and cutouts.
      for (let i = 3; i < input.data.length; i += 4) if (input.data[i] !== 255) return null
      warp = portraitPass(gl, canvas, input, program(gl, warpFragment, warpVertex))
    }
    const drawn = warp.draw(edit, trace)
    check(gl)
    if (!drawn) return null
    const bitmap = canvas.transferToImageBitmap()
    status.frames++
    return bitmap
  } catch {
    // Isolate a failed shader or allocation from unrelated colour passes.
    releasePortrait()
    warpFailed = true
    return null
  }
}

export function gpuInfo(probe = true) {
  if (probe) initialize()
  return { ...status, portraitResident: !!warp }
}
