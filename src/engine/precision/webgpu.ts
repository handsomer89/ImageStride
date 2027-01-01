/// <reference types="@webgpu/types" />
import type { Edit } from '../../core/model.ts'
import { sampleInterval } from '../previewMemory.ts'
import { tileEdge as edge } from './gpuBudget.ts'
import { floatCurve, orderedPoints } from '../curveSpline.ts'
import { lumaCurve } from '../luma.ts'
import { hasFinish } from '../finishing/settings.ts'
import { defaults, tonalDelta, portraitRadius } from '../imaging.ts'
import type { LocalAdjust } from '../localAdjust.ts'
import { preparedLutTable } from '../lut.ts'
import { hasMicro, hasNoise } from '../develop/settings.ts'
import { needsSkin, needsFabric } from './retouch.ts'
import { hasPortrait } from '../portrait/settings.ts'
import { hasRegion } from '../masks/semantic.ts'
import { hasScene } from './scene.ts'
import { unsupportedEdit } from './cpu.ts'
import { colorParameters } from './color.ts'
import { outputGeometry } from './geometry.ts'
import { checkSurface, needsShoulder, type LinearSurface, type Rgb16 } from './surface.ts'
import { precisionShader, displayShader } from './webgpuShader.ts'

type Fallback = { reason: 'unavailable' | 'software' | 'limits' | 'effects' | 'device' }
type Rendered = { image: Rgb16; adapter: string; intermediate: string }
type Presented = Omit<Rendered, 'image'> & { bitmap: ImageBitmap }
type Geometry = ReturnType<typeof outputGeometry>

const maskKind = { radial: 1, linear: 2, luminance: 3 } as const
function activeLocal({ local }: Edit) {
  return local && (local.exposure || local.temp || local.saturation) ? local : undefined
}

// Do not partially accelerate a stack. The caller replays the whole edit on
// CPU if even one enabled operator is not represented in the shader.
export function gpuSupports(edit: Edit, input: LinearSurface) {
  // Skin neighbourhoods require the oriented sRGB plate, after any facial
  // repairs. Per-person adjustments stay on the shared CPU implementation.
  if (needsSkin(edit) && (!input.transfer || edit.rotation || edit.mirror ||
    edit.individuals.length || edit.complexion?.patches.length || edit.portrait)) return false
  const local = activeLocal(edit)
  // A hard edge can flip a whole pixel when two backends differ by one
  // ULP. The UI's smallest nonzero feather is 1%. Use CPU below that.
  if (local && (!Object.hasOwn(maskKind, local.kind) || !(local.feather >= 1))) return false
  return !(
    unsupportedEdit(edit, false) || needsFabric(edit) || hasScene(edit) ||
    edit.spots.length || edit.healing?.length ||
    (edit.develop && (hasMicro(edit.develop) || hasNoise(edit.develop) || edit.develop.blotches)) ||
    hasFinish(edit.finish) || edit.develop?.profile?.amount || edit.warps.length ||
    (edit.portrait && hasPortrait(edit.portrait)) ||
    // Even a flat mixer selects the legacy general Luma curve path on CPU.
    (edit.mixer && edit.curves?.luma?.length) ||
    edit.mixer?.some(m => m && (m.hue !== 0 || m.sat !== 0 || m.lum !== 0)) ||
    edit.semantic?.layers.some(hasRegion) || edit.values.grain || edit.values.sharpness
  )
}

// Frame ends in a scalar table offset, rounded to the WGSL struct's
// 16-byte alignment. The combined curve and 33³ Cube table stays <2 MiB.
const frameWords = 48
function fits(limits: GPUSupportedLimits) {
  const bytes = edge * edge * 16
  return limits.maxTextureDimension2D >= edge &&
    limits.maxBufferSize >= bytes && limits.maxStorageBufferBindingSize >= bytes &&
    limits.maxUniformBufferBindingSize >= frameWords * 4 &&
    limits.maxStorageBuffersPerShaderStage >= 5 && limits.maxStorageTexturesPerShaderStage >= 1 &&
    limits.maxSampledTexturesPerShaderStage >= 1 && limits.maxComputeInvocationsPerWorkgroup >= 64 &&
    limits.maxComputeWorkgroupSizeX >= 64 && limits.maxComputeWorkgroupsPerDimension >= edge * edge / 64
}

// Store integer bounds and fractional pixel coverage separately. Deriving
// these from absolute output coordinates in double precision avoids changing
// border weights at tile boundaries or losing subpixels on wide photographs.
function axis(
  table: Float32Array, offset: number, pos: number, count: number, origin: number, step: number,
  full: number, margin: number,
) {
  const start = Math.max(0, Math.floor(origin + pos * step) - margin)
  let last = start
  for (let i = 0; i < count; i++) {
    const a = origin + (pos + i) * step
    const b = origin + (pos + i + 1) * step
    const first = Math.floor(a)
    last = Math.min(full - 1, Math.max(first, Math.ceil(b) - 1))
    table[offset++] = first - start
    table[offset++] = last - start
    table[offset++] = first === last ? 1 : first + 1 - a
    table[offset++] = b - last
  }
  return { start, length: Math.min(full, last + 1 + margin) - start }
}

// Project the same pixel centres as maskFor(), using the full oriented
// dimensions. Store two contributions per axis, not a full-resolution mask.
// The residual pair keeps nearly cancelling terms accurate on thin, rotated
// ellipses. At most 48 KiB of additional data per tile.
function projectMask(
  table: Float32Array, offset: number, local: LocalAdjust, width: number, height: number,
  x: ReturnType<typeof axis>, y: ReturnType<typeof axis>,
) {
  const angle = local.angle * Math.PI / 180
  const cos = Math.abs(local.angle) === 90 ? 0 : Math.cos(angle)
  const sin = local.angle % 180 ? Math.sin(angle) : 0
  function append(u: number, v: number) {
    table[offset++] = u
    table[offset++] = v
    table[offset++] = u - Math.fround(u)
    table[offset++] = v - Math.fround(v)
  }
  if (local.kind === 'linear') {
    const length = width * Math.abs(cos) + height * Math.abs(sin)
    const center = (local.x / 100 - 0.5) * length
    for (let i = 0; i < x.length; i++)
      append(((x.start + i + 0.5 - width / 2) * cos - center) / length, 0)
    for (let i = 0; i < y.length; i++)
      append((y.start + i + 0.5 - height / 2) * sin / length, 0)
    return
  }
  const rx = width * Math.max(1, local.rx) / 100, ry = height * Math.max(1, local.ry) / 100
  for (let i = 0; i < x.length; i++) {
    const dx = x.start + i + 0.5 - width * local.x / 100
    append(dx * cos / rx, -dx * sin / ry)
  }
  for (let i = 0; i < y.length; i++) {
    const dy = y.start + i + 0.5 - height * local.y / 100
    append(dy * sin / rx, dy * cos / ry)
  }
}

// Only the rectangle changes on CPU. Apply the rotation and mirror to all
// samples during the first compute pass, before any resampling.
function upload(
  input: LinearSurface, edit: Edit, scratch: Uint16Array<ArrayBuffer>,
  x: number, y: number, w: number, h: number,
) {
  const turn = edit.rotation
  const u = edit.mirror ? (turn % 2 ? input.height : input.width) - x - w : x
  const sx = [u, y, input.width - u - w, input.width - y - h][turn]
  const sy = [y, input.height - u - w, input.height - y - h, u][turn]
  const rows = turn % 2 ? w : h
  const stride = (turn % 2 ? h : w) * 3
  const start = 3 * (sy * input.width + sx)
  const size = stride * rows
  if (stride === input.width * 3 && size % 2 === 0 && input.data.buffer instanceof ArrayBuffer)
    return new Uint16Array(input.data.buffer, input.data.byteOffset + start * 2, size)
  for (let i = 0; i < rows; i++) {
    const at = start + i * input.width * 3
    scratch.set(input.data.subarray(at, at + stride), i * stride)
  }
  return scratch.subarray(0, size + size % 2)
}

type Resources = {
  device: GPUDevice
  name: string
  software: boolean
  buffers: Map<string, GPUBuffer>
  preview?: WeakRef<Uint16Array>
  resident?: { buffer: GPUBuffer; grid: string; atEnd: boolean }
  luma?: { table: Float32Array; offset: number; buffer: GPUBuffer }
  high?: GPUTexture
  pipelines?: GPUComputePipeline[]
  display?: { canvas: OffscreenCanvas; context: GPUCanvasContext }
  present?: GPUComputePipeline
  prepared?: boolean
  released?: boolean
}

// The worker has at most one outstanding frame. Reuse one configured canvas
// during a gesture. The transferred bitmap belongs to the recipient.
function releaseDisplay(owner?: Resources) {
  if (!owner?.display) return
  const { context } = owner.display
  owner.display = undefined
  context.unconfigure()
}

function displayTarget(owner: Resources, width: number, height: number) {
  const target = owner.display
  if (target && target.canvas.width === width && target.canvas.height === height) return target
  releaseDisplay(owner)
  const canvas = new OffscreenCanvas(width, height)
  const context = canvas.getContext('webgpu')
  if (!context) throw Error('Preview surface unavailable')
  context.configure({
    device: owner.device, format: 'rgba8unorm', colorSpace: 'srgb', alphaMode: 'opaque',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST,
  })
  return owner.display = { canvas, context }
}

// At most one buffer per binding and one high plane, even when switching
// between draft and full previews. Never reuse a developed or resized tile.
async function draw(resources: Resources, input: LinearSurface, edit: Edit, g: Geometry, screen: boolean): Promise<Rgb16 | ImageBitmap> {
  const { device, buffers } = resources
  if (!resources.pipelines) {
    const module = device.createShaderModule({ code: precisionShader })
    resources.pipelines = await Promise.all(['develop', 'resize', 'skinRows'].map((entryPoint) =>
      device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } }),
    ))
    if (resources.released) throw Error('Device lost')
  }
  const [develop, regular, skinRows] = resources.pipelines
  const resize = screen ? resources.present! : regular
  const { width, height, fullWidth, fullHeight, stepX, stepY } = g
  const domain = input.domain ?? { x: 0, y: 0, width: fullWidth, height: fullHeight }
  const radius = edit.values.smooth || edit.values.even ? portraitRadius(domain.width, domain.height) : 0
  // Include both filter margins and the fractional crop boundary.
  const pad = 2 * radius + 2
  const cols = Math.min(width, Math.floor((edge - pad) / Math.max(1, stepX)))
  const rows = Math.min(height, Math.floor((edge - pad) / Math.max(1, stepY)))
  const w = Math.min(fullWidth, Math.ceil(cols * stepX) + pad)
  const h = Math.min(fullHeight, Math.ceil(rows * stepY) + pad)
  const align = (n: number) => Math.ceil(n / 4) * 4
  const buffer = (slot: string, size: number, usage: GPUBufferUsageFlags) => {
    const previous = buffers.get(slot)
    if (previous && previous.size >= size && previous.usage === usage) return previous
    previous?.destroy()
    const b = device.createBuffer({ size: align(size), usage })
    buffers.set(slot, b)
    return b
  }
  const usage = GPUBufferUsage
  const info = new Uint32Array(frameWords)
  const params = buffer('params', info.byteLength, usage.UNIFORM | usage.COPY_DST)
  const local = activeLocal(edit)
  if (local) {
    const kind = maskKind[local.kind]
    new Float32Array(info.buffer, 128).set([
      2 ** (local.exposure + local.temp * 0.006), 2 ** local.exposure,
      2 ** (local.exposure - local.temp * 0.008), 1 + local.saturation / 100,
      local.invert ? -kind : kind, local.feather / 100, local.low / 100, local.high / 100,
    ])
  }
  // Share the CPU splines and tone response. Keep master and channel
  // curves separate so neither lookup rounds to a byte or integer node.
  const a = edit.values
  const hasTone = !!(a.contrast || a.shadows || a.highlights || a.whites || a.blacks)
  // These four offsets fill p.curves exactly. A fifth would overwrite
  // p.low.x (Cube domain minimum). Luma also stores linear target values.
  const { rgb, red: rCurve, green: gCurve, blue: bCurve, luma } = edit.curves ?? {}
  const curves = [rgb, rCurve, gCurve, bCurve]
  const light = lumaCurve(luma)
  const points = curves.filter(c => c?.length).length * 65536 + (light?.length ?? 0)
  const lut = edit.lut
  const cube = lut?.enabled && lut.strength ? preparedLutTable(lut) : undefined
  const tables = buffer('tables', (4096 + points + (cube?.table.length ?? 0)) * 4, usage.STORAGE | usage.COPY_DST)
  if (hasTone) device.queue.writeBuffer(tables, 0, tonalDelta(a))
  let offset = 4096
  if (cube && lut) {
    const [r, g, b, r1, g1, b1] = cube.limits
    new Float32Array(info.buffer, 96).set([r, g, b, lut.strength / 100, r1, g1, b1, cube.size])
    device.queue.writeBuffer(tables, 4 * offset, cube.table)
    offset += cube.table.length
  }
  curves.forEach((curve, index) => {
    if (!curve?.length) return
    info[20 + index] = offset
    device.queue.writeBuffer(tables, 4 * offset, floatCurve(curve))
    offset += 65536
  })
  if (light) {
    info[40] = offset
    // The spline is immutable and keyed by its knots across worker jobs.
    // A changed Cube or RGB stack can move it or replace the backing buffer.
    const cached = resources.luma
    if (cached?.table !== light || cached.offset !== offset || cached.buffer !== tables) {
      device.queue.writeBuffer(tables, 4 * offset, light)
      resources.luma = { table: light, offset, buffer: tables }
    }
  } else resources.luma = undefined
  const source = buffer('source', w * h * 6, usage.STORAGE | usage.COPY_DST)
  const spatial = local && local.kind !== 'luminance' ? local : undefined
  const table = new Float32Array((cols + rows + (spatial ? w + h : 0)) * 4)
  const axes = buffer('axes', table.byteLength, usage.STORAGE | usage.COPY_DST)
  const low = buffer('low', w * h * 4, usage.STORAGE)
  const high = resources.high
  if (!high || high.width < w || high.height < h) {
    const size = [w, h]
    high?.destroy()
    resources.high = device.createTexture({
      format: 'rgba16float', size,
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    })
  }
  const view = resources.high!.createView()
  const pitch = (n: number) => Math.ceil(n / 64) * 256
  const outputBytes = Math.max(radius ? w * h * 16 : 16, (screen ? pitch(cols) : cols * 6) * rows)
  const output = buffer('output', outputBytes, usage.STORAGE | usage.COPY_SRC)
  const moments = { binding: 8, resource: { buffer: output } }
  const horizontal = radius && device.createBindGroup({
    layout: skinRows.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: params } }, { binding: 1, resource: { buffer: source } }, moments],
  })
  const first = device.createBindGroup({
    layout: develop.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: params } }, { binding: 1, resource: { buffer: source } },
      { binding: 2, resource: view }, { binding: 3, resource: { buffer: low } },
      { binding: 5, resource: { buffer: axes } }, { binding: 7, resource: { buffer: tables } }, moments,
    ],
  })
  const second = device.createBindGroup({
    layout: resize.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: params } }, { binding: 3, resource: { buffer: low } },
      { binding: 4, resource: view }, { binding: 5, resource: { buffer: axes } },
      { binding: 6, resource: { buffer: output } },
    ],
  })
  const { red, green, blue, softGain } = colorParameters(edit)
  new Float32Array(info.buffer, 176).set([a.smooth, a.even, a.brighten, radius])
  info.set([edit.rotation, Number(edit.mirror), Number(needsShoulder(input)), Number(input.transfer === 'srgb')], 4)
  new Float32Array(info.buffer, 32).set([
    red * input.scale, green * input.scale, blue * input.scale, softGain,
    1 + a.saturation / 100, a.vibrance / 100, a.vignette * 0.0065, Number(hasTone),
  ])
  // Only the worker's immutable, uncropped proxy may still be in 'source'.
  // Start at the last tile of the previous traversal. Every edit still runs
  // both passes, including on a hit. A different upload evicts that tile.
  const grid = resources.preview?.deref() === input.data && !edit.crop && stepX === 1 && stepY === 1
    ? [width, height, edit.rotation, edit.mirror, radius].join('/') : undefined
  const last = resources.resident
  const reuse = last && last.grid === grid && last.buffer === source
  const reverse = reuse && last.atEnd
  resources.resident = undefined
  let scratch: Uint16Array<ArrayBuffer> | undefined
  const target = screen ? resources.display! : undefined
  const texture = target?.context.getCurrentTexture()
  const data = screen ? undefined : new Uint16Array(width * height * 3)
  for (let row = 0; row < height; row += rows) {
    const y = reverse ? Math.floor((height - 1) / rows) * rows - row : row
    const dy = Math.min(rows, height - y)
    for (let col = 0; col < width; col += cols) {
      const x = reverse ? Math.floor((width - 1) / cols) * cols - col : col
      const dx = Math.min(cols, width - x)
      const a = axis(table, 0, x, dx, g.left, stepX, fullWidth, radius)
      const b = axis(table, dx * 4, y, dy, g.top, stepY, fullHeight, radius)
      const ox = a.start + domain.x, oy = b.start + domain.y
      if (spatial) projectMask(table, (dx + dy) * 4, spatial, domain.width, domain.height,
        { start: ox, length: a.length }, { start: oy, length: b.length })
      info.set([a.length, b.length, dx, dy])
      info.set([ox, oy, domain.width, domain.height], 16)
      device.queue.writeBuffer(params, 0, info)
      device.queue.writeBuffer(axes, 0, table)
      if (!reuse || row || col) {
        scratch ??= new Uint16Array(align(w * h * 6) / 2)
        device.queue.writeBuffer(source, 0, upload(input, edit, scratch, a.start, b.start, a.length, b.length))
      }
      const commands = device.createCommandEncoder()
      const run = (pipeline: GPUComputePipeline, bindings: GPUBindGroup, count: number) => {
        const pass = commands.beginComputePass()
        pass.setPipeline(pipeline)
        pass.setBindGroup(0, bindings)
        pass.dispatchWorkgroups(Math.ceil(count / 64))
        pass.end()
      }
      if (horizontal) run(skinRows, horizontal, a.length * b.length)
      run(develop, first, a.length * b.length)
      if (texture) {
        run(resize, second, dx * dy)
        commands.copyBufferToTexture({ buffer: output, bytesPerRow: pitch(dx) },
          { texture, origin: [x, y] }, [dx, dy])
        device.queue.submit([commands.finish()])
        continue
      }
      run(resize, second, Math.ceil(dx * dy / 2))
      const size = align(dx * dy * 6)
      const readback = buffer('readback', cols * rows * 6, usage.COPY_DST | usage.MAP_READ)
      commands.copyBufferToBuffer(output, 0, readback, 0, size)
      device.queue.submit([commands.finish()])
      await readback.mapAsync(GPUMapMode.READ, 0, size)
      try {
        const result = new Uint16Array(readback.getMappedRange(0, size))
        for (let row = 0; row < dy; row++)
          data!.set(result.subarray(row * dx * 3, (row + 1) * dx * 3), ((y + row) * width + x) * 3)
      } finally {
        readback.unmap()
      }
    }
  }
  if (grid) resources.resident = { buffer: source, grid, atEnd: !reverse }
  if (!target) return { width, height, data: data! }
  // The transfer takes ownership of this frame. The caller checks the
  // device's error scopes before publishing it, without a second queue wait.
  return target.canvas.transferToImageBitmap()
}

// A workspace owns a single serial session, never a process-wide pool.
// Loss or an allocation/validation error disables this session. Only a
// new admission can replace it after the workspace's retry interval.
// Ordinary callers may mutate their pixels between renders. Opt in only
// for the stable worker-owned proxy, never a generic input or export.
export function createGpuSession(stablePreview?: LinearSurface, probe = false) {
  let preview = stablePreview && new WeakRef(stablePreview.data)
  let current: Resources | undefined
  let busy = false
  let blocked: Fallback | undefined
  function unavailable(reason: Fallback['reason']) {
    blocked ??= { reason }
    return blocked
  }
  function releaseTiles(resource = current) {
    if (!resource) return
    for (const buffer of resource.buffers.values()) buffer.destroy()
    resource.buffers.clear()
    resource.high?.destroy()
    resource.high = undefined
    resource.resident = undefined
    resource.luma = undefined
  }
  function dispose() {
    blocked = { reason: 'device' }
    const resource = current
    if (!resource) return
    current = undefined
    resource.released = true
    releaseDisplay(resource)
    releaseTiles(resource)
    resource.device.destroy()
  }

  // Once a recovery attempt expires, blocked also invalidates a late adapter
  // or device. Only initialization is timed, never a full-size render.
  async function open(allowSoftware: boolean) {
    const adapter = await globalThis.navigator?.gpu?.requestAdapter({ powerPreference: 'high-performance' })
    if (!adapter) return unavailable('unavailable')
    const info = adapter.info
    const name = [info.vendor, info.architecture, info.description].filter(Boolean).join(' ')
    const software = !!info.isFallbackAdapter ||
      /swiftshader|llvmpipe|softpipe|warp\b|software|basic render|lavapipe/i.test(name)
    if (software && !allowSoftware) return unavailable('software')
    if (!adapter.features.has('core-features-and-limits') || !fits(adapter.limits))
      return unavailable('limits')
    if (blocked) return blocked
    const device = await adapter.requestDevice()
    if (blocked || !fits(device.limits)) {
      device.destroy()
      return unavailable('limits')
    }
    current = { device, name, software, preview, buffers: new Map() }
    void device.lost.then(dispose)
    device.addEventListener('uncapturederror', dispose, { once: true })
  }

  function run(input: LinearSurface, edit: Edit, maxEdge: number, allowSoftware: boolean): Promise<Rendered | Fallback>
  function run(input: LinearSurface, edit: Edit, maxEdge: 0, allowSoftware: false, screen: true): Promise<Presented | Fallback>
  async function run(
    input: LinearSurface, edit: Edit, maxEdge: number, allowSoftware: boolean, screen = false,
  ): Promise<Rendered | Presented | Fallback> {
    checkSurface(input)
    // Legacy projects can omit newer slider values. Keep a missing
    // softExposure flag unchanged so those edits still use linear EV.
    edit = { ...edit, values: { ...defaults, ...edit.values } }
    if (!gpuSupports(edit, input)) return { reason: 'effects' }
    if (edit.curves?.luma?.length) {
      // Very steep transitions magnify small differences in GPU sRGB pow()
      // and dot(). Keep those graphs on the high-depth CPU transfer tables.
      const points = orderedPoints(edit.curves.luma)
      for (let i = 1; i < points.length; i++) {
        const [x, y] = points[i], [prevX, prevY] = points[i - 1]
        if (Math.abs(y - prevY) > 4 * (x - prevX)) return { reason: 'limits' }
      }
    }
    if (edit.lut?.enabled && edit.lut.strength) {
      // Narrow domains may collapse in f32. Preserve the CPU's f64 domain
      // arithmetic instead of dividing by zero or using the wrong Cube cell.
      const cube = preparedLutTable(edit.lut)
      if (!cube || [0, 1, 2].some(i => cube.limits[i + 3] - cube.limits[i] < 1e-4))
        return { reason: 'limits' }
    }
    const g = outputGeometry(input, edit, maxEdge)
    if (Math.max(g.stepX, g.stepY) > 32 || new Uint8Array(Uint16Array.of(1).buffer)[0] !== 1)
      return { reason: 'limits' }
    if (busy) return { reason: 'device' }
    if (blocked) return blocked
    busy = true
    try {
      if (!current) {
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          const failure = probe ? await Promise.race([open(allowSoftware), new Promise<Fallback>(resolve => {
            timer = setTimeout(() => resolve(unavailable('device')), sampleInterval)
          })]) : await open(allowSoftware)
          if (failure) return failure
          if (!current) return unavailable('device')
        } finally { clearTimeout(timer) }
      }
      // Explicit test permission applies to this invocation only.
      if (current.software && !allowSoftware) return { reason: 'software' }
      const { device, name } = current
      if (screen && (!current.present || preview?.deref() !== input.data || maxEdge || (edit.crop && !input.domain) ||
        Math.max(g.width, g.height) > device.limits.maxTextureDimension2D))
        return { reason: 'limits' }
      if (screen) {
        try { displayTarget(current, g.width, g.height) } catch {
          current.present = undefined
          return { reason: 'limits' }
        }
      }
      for (const filter of ['internal', 'out-of-memory', 'validation'] as const) device.pushErrorScope(filter)
      const image = await draw(current, input, edit, g, screen).finally(async () => {
        const errors = await Promise.allSettled([device.popErrorScope(), device.popErrorScope(), device.popErrorScope()])
        if (errors.some(e => e.status === 'rejected' || e.value)) dispose()
      })
      if (!current) {
        if ('close' in image) image.close()
        return { reason: 'device' }
      }
      const backend = { adapter: name || 'WebGPU', intermediate: 'rgba16float + residual' }
      return 'close' in image ? { bitmap: image, ...backend } : { image, ...backend }
    } catch {
      dispose()
      return { reason: 'device' }
    } finally {
      busy = false
    }
  }
  // Optional preview pipeline. Compile outside pointer handling. If absent or
  // still compiling, use the existing RGB16 path without delaying this frame.
  function prepareDisplay() {
    const owner = current
    if (!owner || owner.prepared || !preview || owner.software || blocked || busy) return
    owner.prepared = true
    const { device } = owner
    try {
      if (typeof OffscreenCanvas === 'undefined' || !new OffscreenCanvas(1, 1).getContext('webgpu')) return
      device.pushErrorScope('validation')
    } catch { return }
    try {
      const module = device.createShaderModule({ code: precisionShader + displayShader })
      const pipeline = device.createComputePipelineAsync({
        layout: 'auto', compute: { module, entryPoint: 'display' },
      })
      void Promise.all([pipeline, device.popErrorScope()]).then(([value, error]) => {
        if (!error && owner === current && !owner.released) owner.present = value
      }).catch(() => {})
    } catch {
      void device.popErrorScope().catch(() => {})
    }
  }
  return {
    // A completed portrait plate is immutable too. Never reuse a tile
    // across a change of source, even when its dimensions are unchanged.
    selectPreview(input: LinearSurface) {
      if (!preview || preview.deref() === input.data) return
      preview = new WeakRef(input.data)
      if (current) {
        current.preview = preview
        current.resident = undefined
      }
    },
    run, dispose, releaseTiles, prepareDisplay, displayReady: () => !!current?.present,
    allocated: () => busy || !!current, presenting: () => !!current?.display,
    releaseDisplay: () => { if (!busy) releaseDisplay(current) },
  }
}
export type GpuSession = ReturnType<typeof createGpuSession>

export async function renderWebGpu(
  input: LinearSurface, edit: Edit, maxEdge: number, options: { allowSoftware?: boolean; session?: GpuSession } = {},
): Promise<Rendered | Fallback> {
  const session = options.session ?? createGpuSession()
  try {
    return await session.run(input, edit, maxEdge, options.allowSoftware === true)
  } finally {
    if (!options.session) session.dispose()
  }
}
