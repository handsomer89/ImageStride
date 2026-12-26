// Generate a local, self-contained viewer for four actual ImageStride exports.
// node tests/desktop/compare-report.mjs .local/path-to-exports
// Optional metrics.json: {"focus":{"x":0.55,"y":0.45},"classic":{"ms":21,"changedPixels":1200},
//   "neural":{"label":"AI 祛瑕","ms":320},"hybrid":{"ms":383},"note":"相同强度与裁切"}
// Focus coordinates are normalized; timings and pixel counts refer to the entire image.
import { readFile, realpath, writeFile, rename, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

if (!process.argv[2]) throw Error('请指定包含四份 PNG 导出的目录')
const dir = await realpath(process.argv[2])
const names = ['original', 'classic', 'neural', 'hybrid']
const defaults = ['原图', '经典算法', 'AI 祛瑕', '混合修复']
const metrics = await readFile(join(dir, 'metrics.json'), 'utf8')
  .then((text) => JSON.parse(text.replace(/^\uFEFF/, '')))
  .catch((error) => {
    if (error.code !== 'ENOENT') throw error
    return {}
  })

function clean(value, length, fallback) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, length) : fallback
}

function coordinate(value) {
  return Number.isFinite(value) && value >= 0 && value <= 1 ? value : 0.5
}

async function load(name) {
  const file = name + '.png'
  const bytes = await readFile(join(dir, file))
  const signature = '89504e470d0a1a0a0000000d49484452'
  if (bytes.length < 45 || bytes.toString('hex', 0, 16) !== signature) throw Error(file + ' 缺少 PNG 文件头')
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  if (!width || !height) throw Error(file + ' 的尺寸无效')
  return { width, height, data: bytes.toString('base64') }
}

const sources = await Promise.all(names.map(load))
const { width, height } = sources[0]
if (sources.some((photo) => photo.width !== width || photo.height !== height))
  throw Error('四张照片必须等宽、等高。请使用相同原图、尺寸和裁剪区域重新导出。')

const config = {
  width,
  height,
  note: clean(metrics?.note, 120, ''),
  x: coordinate(metrics?.focus?.x),
  y: coordinate(metrics?.focus?.y),
  entries: names.map((name, i) => {
    const m = metrics?.[name]
    const details = []
    if (Number.isFinite(m?.ms) && m.ms >= 0)
      details.push(m.ms.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + ' ms')
    const count = m?.changedPixels
    if (Number.isSafeInteger(count) && count >= 0 && count <= width * height)
      details.push('改动 ' + count.toLocaleString('zh-CN') + ' px')
    return { label: i ? clean(m?.label, 22, defaults[i]) : defaults[0], details: details.join(' · ') }
  }),
}

// Runs directly in the generated document. The source images are embedded once,
// byte for byte. All four detail panes share the same sensor-pixel coordinates.
async function view({ width, height, entries, x, y, note }) {
  const $ = (selector) => document.querySelector(selector)
  const all = (selector) => [...document.querySelectorAll(selector)]
  const photos = all('#sources img')
  const modes = all('#modes button')
  const scales = all('#scales button')
  const divider = $('#divider')
  const clamp = (v, low, high) => Math.max(low, Math.min(high, v))
  const point = {
    x: Math.min(width - 1, Math.floor(x * width)),
    y: Math.min(height - 1, Math.floor(y * height)),
  }
  const center = { x: width / 2, y: height / 2 }
  let zoom = null
  let mode = innerWidth < 720 ? 1 : 0
  let active = 2
  let split = 0.5
  let magnification = 2
  let peek = false
  let showFrame = true
  let geometry
  let pending = false
  const pixel = document.createElement('canvas')
  pixel.width = pixel.height = 1
  const probe = pixel.getContext('2d', { willReadFrequently: true })

  function pressed(button, state) {
    button.setAttribute('aria-pressed', String(state))
  }

  function panel(selector, id) {
    const el = $(selector).content.firstElementChild.cloneNode(true)
    el.querySelector('strong').textContent = entries[id].label
    el.querySelector('canvas').setAttribute('aria-label', entries[id].label)
    return el
  }

  $('#dimensions').textContent = width + ' × ' + height + ' px'
  $('#note').textContent = note
  const samples = entries.map((entry, id) => {
    const sample = panel('#sample-template', id)
    $('#samples').append(sample)
    return sample
  })
  const panels = entries
    .map((entry, id) => {
      if (!id) return null
      const pane = panel('#pane-template', id)
      pane.querySelector('kbd').textContent = id
      pane.querySelector('small').textContent = entry.details
      pane.querySelector('button').onclick = () => select(id)
      $('#row').append(pane)
      return pane
    })
    .slice(1)

  try {
    await Promise.all(photos.map((image) => image.decode()))
    if (photos.some((image) => image.naturalWidth !== width || image.naturalHeight !== height))
      throw Error('图片方向与导出尺寸不一致')
  } catch {
    $('#loading').textContent = '无法读取全部 PNG，请检查导出文件及图片方向后重新生成对比页。'
    return
  }
  $('#loading').remove()

  // Display 100% as one source pixel per physical screen pixel, even on HiDPI.
  function prepare(canvas) {
    const box = canvas.getBoundingClientRect()
    const w = Math.max(1, Math.round(box.width * devicePixelRatio))
    const h = Math.max(1, Math.round(box.height * devicePixelRatio))
    if (canvas.width !== w) canvas.width = w
    if (canvas.height !== h) canvas.height = h
    const ctx = canvas.getContext('2d')
    ctx.clearRect(0, 0, w, h)
    return { ctx, w, h }
  }

  function frame(w, h) {
    const fit = Math.min(w / width, h / height)
    const factor = zoom ?? fit
    const iw = width * factor,
      ih = height * factor
    const left = iw <= w ? (w - iw) / 2 : clamp(w / 2 - center.x * factor, w - iw, 0)
    const top = ih <= h ? (h - ih) / 2 : clamp(h / 2 - center.y * factor, h - ih, 0)
    const start = Math.max(0, left),
      end = Math.min(w, left + iw)
    return { w, h, fit, factor, left: Math.round(left), top: Math.round(top), start, end }
  }

  function updateSamples() {
    $('#coord').textContent = 'X ' + point.x + '   Y ' + point.y
    for (const [id, el] of samples.entries()) {
      const { ctx, w, h } = prepare(el.querySelector('canvas'))
      ctx.imageSmoothingEnabled = false
      const left = Math.floor(w / 2 - (point.x + 0.5) * magnification)
      const top = Math.floor(h / 2 - (point.y + 0.5) * magnification)
      ctx.drawImage(photos[id], left, top, width * magnification, height * magnification)
      probe.clearRect(0, 0, 1, 1)
      probe.drawImage(photos[id], point.x, point.y, 1, 1, 0, 0, 1, 1)
      const rgba = probe.getImageData(0, 0, 1, 1).data
      el.querySelector('small').textContent = 'RGB ' + rgba.slice(0, 3).join(' ')
    }
  }

  function draw() {
    pending = false
    const sample = samples[0].querySelector('canvas')
    for (const [index, pane] of panels.entries()) {
      if (pane.hidden) continue
      const id = index + 1
      const canvas = pane.querySelector('canvas')
      const { ctx, w, h } = prepare(canvas)
      const g = frame(w, h)
      if (id === active) geometry = g
      const { factor, left, top, start, end } = g
      const paint = (item) => ctx.drawImage(photos[item], left, top, width * factor, height * factor)
      ctx.imageSmoothingEnabled = factor < 1
      ctx.imageSmoothingQuality = 'high'
      const wipe = mode === 1 && !peek
      const cut = Math.round(start + (end - start) * split)
      if (wipe) {
        ctx.save()
        ctx.beginPath()
        ctx.rect(0, 0, cut, h)
        ctx.clip()
        paint(0)
        ctx.restore()
        ctx.save()
        ctx.beginPath()
        ctx.rect(cut, 0, w - cut, h)
        ctx.clip()
        paint(id)
        ctx.restore()
        divider.style.left = (100 * cut) / w + '%'
        divider.setAttribute('aria-valuenow', Math.round(split * 100))
        divider.setAttribute('aria-valuetext', '原图占 ' + Math.round(split * 100) + '%')
      } else paint(peek ? 0 : id)
      const box = pane.querySelector('.focus')
      box.hidden = !showFrame || peek
      box.style.left = (100 * (left + (point.x + 0.5) * factor)) / w + '%'
      box.style.top = (100 * (top + (point.y + 0.5) * factor)) / h + '%'
      box.style.width = (100 * sample.width * factor) / magnification / w + '%'
      box.style.height = (100 * sample.height * factor) / magnification / h + '%'
      pane.querySelector('.before').hidden = !peek && (!wipe || split === 0)
      pane.querySelector('.after').hidden = !wipe || split === 1
      pane.querySelector('.after').textContent = entries[id].label
    }
    divider.hidden = mode !== 1 || peek
    $('#zoom').textContent = +(geometry.factor * 100).toFixed(1) + '%'
    pressed($('#fit'), zoom === null)
    pressed($('#actual'), zoom === 1)
    pressed($('#peek'), peek)
    pressed($('#marker'), showFrame)
  }

  function schedule() {
    if (!pending) {
      pending = true
      requestAnimationFrame(draw)
    }
  }

  function select(id, nextMode = mode) {
    active = id
    mode = nextMode
    document.body.dataset.mode = ['columns', 'wipe', 'single'][mode]
    modes.forEach((button, i) => pressed(button, mode === i))
    panels.forEach((pane, i) => {
      pane.hidden = mode !== 0 && i + 1 !== active
      pressed(pane.querySelector('button'), i + 1 === active)
      if (i + 1 === active) pane.querySelector('.stage').append(divider)
    })
    all('#pick button').forEach((button, i) => pressed(button, i + 1 === active))
    $('#pick').hidden = mode === 0
    draw()
  }

  function inspect(px, py) {
    point.x = clamp(Math.floor(px), 0, width - 1)
    point.y = clamp(Math.floor(py), 0, height - 1)
    updateSamples()
    schedule()
  }

  function scaleDetails(step) {
    magnification = clamp(step, 2, 8)
    scales.forEach((button, i) => pressed(button, 2 ** (i + 1) === magnification))
    updateSamples()
    schedule()
  }

  function coordinates(e, canvas) {
    const b = canvas.getBoundingClientRect()
    const g = frame(canvas.width, canvas.height)
    const u = ((e.clientX - b.left) * g.w) / b.width,
      v = ((e.clientY - b.top) * g.h) / b.height
    return { ...g, u, v, x: (u - g.left) / g.factor, y: (v - g.top) / g.factor }
  }

  function scaleTo(value, anchor) {
    const g = anchor ?? geometry
    zoom = value === null ? null : clamp(value, Math.min(g.fit, 1), Math.max(16, g.fit))
    if (zoom === null) {
      center.x = width / 2
      center.y = height / 2
    } else if (anchor) {
      center.x = g.x + (g.w / 2 - g.u) / zoom
      center.y = g.y + (g.h / 2 - g.v) / zoom
    } else {
      center.x = point.x + 0.5
      center.y = point.y + 0.5
    }
    schedule()
  }

  function drag(el, move, press, click) {
    let start
    el.onpointerdown = (e) => {
      if (e.button || !e.isPrimary) return
      el.setPointerCapture(e.pointerId)
      start = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false }
      press?.(e)
    }
    el.onpointermove = (e) => {
      if (!start || start.id !== e.pointerId) return
      const dx = e.clientX - start.x,
        dy = e.clientY - start.y
      if (Math.hypot(dx, dy) > 3) start.moved = true
      if (start.moved) move(e, dx, dy)
    }
    el.onpointerup = (e) => {
      if (start?.id === e.pointerId && !start.moved) click?.(e)
      start = undefined
    }
    el.onlostpointercapture = el.onpointercancel = () => {
      start = undefined
    }
  }

  for (const [index, pane] of panels.entries()) {
    const el = pane.querySelector('canvas')
    let origin
    drag(
      el,
      (e, dx, dy) => {
        center.x = (origin.w / 2 - origin.left - dx * devicePixelRatio) / origin.factor
        center.y = (origin.h / 2 - origin.top - dy * devicePixelRatio) / origin.factor
        schedule()
      },
      (e) => {
        if (active !== index + 1) select(index + 1)
        origin = coordinates(e, el)
      },
      (e) => {
        const hit = coordinates(e, el)
        if (hit.x >= 0 && hit.y >= 0 && hit.x < width && hit.y < height) inspect(hit.x, hit.y)
      },
    )
    el.addEventListener(
      'wheel',
      (e) => {
        if (e.ctrlKey || e.metaKey || !e.deltaY) return
        e.preventDefault()
        const g = coordinates(e, el)
        scaleTo(g.factor * (e.deltaY < 0 ? 1.2 : 1 / 1.2), g)
      },
      { passive: false },
    )
    el.ondblclick = () => scaleTo(zoom === null ? Math.max(1, geometry.fit * 2) : null)
  }

  for (const [index, sample] of samples.entries()) {
    const el = sample.querySelector('canvas')
    let start
    drag(
      el,
      (e, dx, dy) => {
        inspect(
          start.x - (dx * devicePixelRatio) / magnification,
          start.y - (dy * devicePixelRatio) / magnification,
        )
      },
      () => {
        start = { ...point }
      },
      (e) => {
        const b = el.getBoundingClientRect()
        inspect(
          point.x + 0.5 + ((e.clientX - b.left - b.width / 2) * devicePixelRatio) / magnification,
          point.y + 0.5 + ((e.clientY - b.top - b.height / 2) * devicePixelRatio) / magnification,
        )
        if (index) select(index)
      },
    )
  }

  function updateSplit(e) {
    const { u, start, end } = coordinates(e, panels[active - 1].querySelector('canvas'))
    split = clamp((u - start) / (end - start), 0, 1)
    schedule()
  }
  drag(divider, updateSplit, updateSplit)
  divider.ondblclick = () => {
    split = 0.5
    schedule()
  }
  divider.onkeydown = (e) => {
    const value = { ArrowLeft: split - 0.02, ArrowRight: split + 0.02, Home: 0, End: 1 }[e.key]
    if (value === undefined) return
    e.preventDefault()
    e.stopPropagation()
    split = clamp(value, 0, 1)
    schedule()
  }
  function hold(value) {
    peek = value
    schedule()
  }
  const holdButton = $('#peek')
  holdButton.onpointerdown = (e) => {
    if (e.button) return
    holdButton.setPointerCapture(e.pointerId)
    hold(true)
  }
  holdButton.onlostpointercapture = holdButton.onpointerup = holdButton.onpointercancel = () => hold(false)
  window.onblur = () => hold(false)
  document.onkeyup = (e) => {
    if (e.code === 'Space') hold(false)
  }
  document.onkeydown = (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return
    if (e.code === 'Space') {
      e.preventDefault()
      hold(true)
    } else if (['1', '2', '3'].includes(e.key)) select(+e.key)
    else if (e.key === '0') scaleTo(null)
    else if (e.code === 'KeyV') select(active, (mode + 1) % 3)
    else if (e.code === 'KeyR') $('#marker').click()
    else if (e.key === '+' || e.key === '=') $('#in').click()
    else if (e.key === '-') $('#out').click()
    else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault()
      select(((active + (e.key === 'ArrowLeft' ? 1 : 0)) % 3) + 1)
    }
  }
  modes.forEach((button, i) => {
    button.onclick = () => select(active, i)
  })
  scales.forEach((button, i) => {
    button.onclick = () => scaleDetails(2 ** (i + 1))
  })
  all('#pick button').forEach((button, i) => {
    button.textContent = entries[i + 1].label
    button.onclick = () => select(i + 1)
  })
  $('#marker').onclick = () => {
    showFrame = !showFrame
    schedule()
  }
  $('#fit').onclick = () => scaleTo(null)
  $('#actual').onclick = () => scaleTo(1)
  $('#in').onclick = () => scaleTo(geometry.factor * 1.25)
  $('#out').onclick = () => scaleTo(geometry.factor / 1.25)
  const observer = new ResizeObserver(() => {
    updateSamples()
    schedule()
  })
  for (const el of [$('#row'), $('#samples')]) observer.observe(el)
  select(active, mode)
  scaleDetails(2)
}
const document = `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>ImageStride · 本地效果对比</title>
<style>
  :root { color-scheme:dark; --gold:#ffcf54; --line:#35363b; --muted:#b0b3ba; --panel:#202226;
    font:13px/1.4 'Segoe UI','Microsoft YaHei UI','PingFang SC',sans-serif; font-variant-numeric:tabular-nums; color:#e9eaf0; background:#111214 }
  * { box-sizing:border-box }
  [hidden] { display:none!important }
  body { user-select:none; margin:0; display:flex; flex-direction:column; height:100vh; height:100svh; min-height:600px }
  button { color:inherit; font:inherit; border:0; background:none; cursor:pointer; padding:0 11px; white-space:nowrap; border-radius:4px; height:30px }
  button:hover { color:#fff; background:#383a3e }
  button[aria-pressed="true"] { color:var(--gold) }
  button:focus-visible, [tabindex]:focus-visible { outline:2px solid var(--gold); outline-offset:-2px }
  h1,h2,p { margin:0; font-size:inherit }
  h1,h2,strong { font-weight:600 }
  small,.minor { color:var(--muted); font-size:12px; font-weight:400 }
  kbd { font:11px 'Segoe UI',sans-serif; padding:1px 5px; border:1px solid #54575e; border-radius:4px; color:var(--muted) }
  header,header div,.bar,.tools,.pane button,.sample h2,footer { display:flex; align-items:center; gap:10px }
  header { background:#1b1c1f; min-height:54px; padding:0 20px; border-bottom:1px solid var(--line); justify-content:space-between }
  header b { font-size:17px; letter-spacing:-.55px }
  header div { gap:9px }
  i { display:block; background:var(--line); width:1px; height:18px; margin:0 5px }
  #note { font-size:12px; color:#c4c6cb; max-width:62%; text-align:right; user-select:text }
  .bar { flex-shrink:0; padding:8px 16px; justify-content:space-between; gap:12px; background:var(--panel) }
  .bar.top { min-height:50px; border-bottom:1px solid var(--line) }
  .seg { display:flex; align-items:center; padding:3px; border-radius:6px; background:#141518; gap:2px }
  .seg button { display:flex; align-items:center; justify-content:center; gap:7px; height:27px; padding:0 13px; color:#c2c4ca; font-size:12px }
  .seg button[aria-pressed=true] { background:#383a3f; color:var(--gold) }
  .seg button:hover { background:#333438 }
  #modes svg { width:16px; height:16px; stroke:currentColor; stroke-width:1.5; fill:none }
  .tools { gap:4px }
  .tools button { font-size:12px }
  #out,#in { font-size:20px; width:30px; padding:0 }
  #zoom { min-width:55px; text-align:center; font-size:12px }
  #peek { display:flex; align-items:center; border:1px solid #45474e; gap:7px; touch-action:none }
  #peek[aria-pressed=true] { border-color:var(--gold) }
  #row,#samples { display:grid; grid-auto-flow:column; grid-auto-columns:minmax(0,1fr); padding:0 14px; gap:8px }
  #row { flex:1; min-height:235px }
  #samples { height:clamp(162px,25vh,310px); margin-bottom:12px }
  .pane,.sample { min-width:0; display:flex; flex-direction:column; overflow:hidden }
  .pane button,.sample h2 { width:100%; font-size:13px; height:37px; padding:0 9px; text-align:left; border-radius:0 }
  .pane button[aria-pressed=true] kbd { background:var(--gold); color:#151617; border-color:var(--gold) }
  .pane button small,.sample small { margin-left:auto; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
  .stage,.crop { overflow:hidden; flex:1; min-height:0; position:relative; background:#0b0c0e; border:1px solid #303237; border-radius:5px }
  .stage canvas,.crop canvas { position:absolute; width:100%; height:100%; left:0; top:0; cursor:crosshair; touch-action:none }
  .stage canvas:active,.crop canvas:active { cursor:grabbing }
  .focus { position:absolute; transform:translate(-50%,-50%); border:1px solid var(--gold); box-shadow:0 0 0 1px #0006; min-width:4px; min-height:4px; pointer-events:none }
  .before,.after { position:absolute; top:12px; border-radius:3px; background:#15161ad9; color:#fff; font-size:12px; padding:4px 10px; pointer-events:none }
  .before { left:12px }
  .after { right:12px }
  #divider { position:absolute; height:100%; top:0; width:32px; cursor:ew-resize; transform:translateX(-50%); display:grid; place-items:center; touch-action:none }
  #divider::before { content:''; height:100%; position:absolute; width:2px; box-shadow:0 0 4px #0009; background:white }
  #divider svg { position:relative; width:32px; height:32px; background:white; color:#151517; border-radius:50%; box-shadow:0 2px 8px #0006 }
  #divider:hover svg,#divider:hover::before { background:var(--gold) }
  .bottom { padding-top:11px; padding-bottom:0; background:transparent }
  #coord { white-space:pre; font-family:Consolas,monospace; font-size:12px; color:#b3b7be }
  #marker { display:flex; align-items:center; gap:7px }
  #marker::before { content:''; width:10px; height:10px; border:1px solid currentColor }
  #scales button { width:42px; height:24px; padding:0 }
  #scales { background:#25262a }
  .sample h2 { height:30px; color:#ced0d6; padding-left:4px; padding-right:4px; font-size:12px }
  .sample small { font:11px Consolas,monospace; white-space:pre }
  .sample:first-child strong { color:var(--gold) }
  footer { min-height:32px; justify-content:space-between; border-top:1px solid var(--line); padding:5px 16px; color:var(--muted); font-size:12px; background:#1a1b1e }
  footer .hint { display:none }
  body[data-mode=wipe] footer .hint { display:inline }
  #loading { position:fixed; inset:0; display:grid; place-items:center; background:#151619; z-index:2 }
  @media(max-width:1020px){
    #peek kbd,.detail-hint { display:none }
    .bar { gap:5px; padding-inline:10px }
    .seg button,.tools button { padding-inline:8px }
    #pick button { max-width:130px; overflow:hidden; text-overflow:ellipsis }
    #row,#samples { padding-inline:10px; gap:5px }
    .pane button,.sample h2 { gap:5px }
    footer { font-size:11px }
  }
  @media(max-width:800px){
    body { min-height:730px }
    header { min-height:44px; padding:7px 12px; gap:5px; flex-wrap:wrap }
    header b { font-size:15px }
    #note { max-width:none; text-align:left }
    .bar.top { flex-wrap:wrap }
    #pick { order:3; width:100%; justify-content:center }
    .tools { gap:1px }
    #modes svg,body[data-mode=columns] .pane button small,#peek svg,.tools i,footer span:last-child { display:none }
    .bottom .tools:first-child { gap:9px }
    #samples { grid-auto-flow:row; grid-template-columns:repeat(2,minmax(0,1fr)); grid-template-rows:repeat(2,minmax(0,1fr)); height:clamp(245px,34vh,380px) }
    .sample h2 { gap:2px }
    .sample small { font-size:10px }
    footer { padding-inline:10px }
  }
  @media(max-width:535px){
    #modes { width:100%; justify-content:center }
    #modes button { flex:1 }
    .top .tools { width:100%; justify-content:space-between }
    .pane button { font-size:12px; padding-inline:4px }
    .pane strong,.sample strong { overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
    .bottom { flex-wrap:wrap }
    #marker { padding:0 5px }
    #scales button { width:33px }
    .minor { font-size:11px }
    .bottom b { font-size:12px }
  }
</style>
<body>
<div id="loading" role="status">正在读取本地对比图…</div>
<div id="sources" hidden>${sources.map((photo) => '<img alt="" src="data:image/png;base64,' + photo.data + '">').join('')}</div>
<header>
  <div>
    <svg width="26" height="22" viewBox="0 0 30 26" aria-hidden="true"><path fill="#ffcf54" d="M0 24 12 2h7L7 24zM12 24 24 2h6L19 24z"/></svg>
    <b>ImageStride</b><i></i><h1>本地效果对比</h1><span class="minor" id="dimensions"></span>
  </div>
  <p id="note"></p>
</header>
<div class="bar top">
  <div class="seg" id="modes" role="group" aria-label="对比方式">
    <button><svg viewBox="0 0 20 20"><rect x="1" y="3" width="18" height="14" rx="2"/><path d="M7 3v14M13 3v14"/></svg>三栏对比</button>
    <button><svg viewBox="0 0 20 20"><path d="M7 3H2v14h5m6 0h5V3h-5M10 0v20M2 10h16"/></svg>滑动对比</button>
    <button><svg viewBox="0 0 20 20"><rect x="1" y="3" width="18" height="14" rx="2"/><path d="M2 13l4-4 4 4 4-6 5 6"/></svg>单图查看</button>
  </div>
  <div id="pick" class="seg" role="group" aria-label="选择精修方案" hidden><button></button><button></button><button></button></div>
  <div class="tools" role="group" aria-label="联动缩放">
    <button id="out" aria-label="缩小">−</button><span id="zoom"></span><button id="in" aria-label="放大">+</button>
    <button id="fit" title="适应窗口  0">适应</button><button id="actual" title="以选区为中心查看原始像素">100%</button><i></i>
    <button id="peek"><svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M1 9Q9-3 17 9Q9 21 1 9Z"/><circle cx="9" cy="9" r="2.8"/></svg>按住看原图<kbd>空格</kbd></button>
  </div>
</div>
<main id="row" aria-label="同步对比"></main>
<div class="bar bottom">
  <div class="tools"><b>局部细节</b><i></i><span id="coord"></span></div>
  <small class="detail-hint">点击照片选取位置，拖动下方细节可微调取样点</small>
  <div class="tools">
    <button id="marker" title="显示或隐藏取样范围  R">选框</button>
    <div id="scales" class="seg" role="group" aria-label="局部放大倍数"><button>2×</button><button>4×</button><button>8×</button></div>
  </div>
</div>
<section id="samples" aria-label="相同坐标的原图与三种效果"></section>
<footer>
  <span><span class="hint">拖动分界线 · </span>点选取样 · 滚轮缩放 · 拖动平移 · 双击切换倍率</span>
  <span>1 / 2 / 3 选择方案　 V 切换视图　 0 适应窗口　 空格查看原图</span>
</footer>
<template id="pane-template">
  <section class="pane"><button><kbd></kbd><strong></strong><small></small></button>
    <div class="stage"><canvas></canvas><div class="focus"></div><div class="before">原图</div><div class="after"></div></div>
  </section>
</template>
<template id="sample-template">
  <section class="sample"><h2><strong></strong><small title="选取位置的颜色值"></small></h2><div class="crop"><canvas></canvas></div></section>
</template>
<div id="divider" hidden tabindex="0" role="slider" aria-label="原图分界线" aria-valuemin="0" aria-valuemax="100" title="左右拖动分界线，双击回到中间">
  <svg viewBox="0 0 32 32" aria-hidden="true"><path d="m12 11-5 5 5 5m8-10 5 5-5 5" fill="none" stroke="currentColor" stroke-width="2"/></svg>
</div>
<script>(${view.toString()})(${JSON.stringify(config).replaceAll('<', '\\u003c')})</script>
</body>
</html>`

const temp = join(dir, 'compare-' + randomUUID() + '.tmp')
const output = join(dir, 'compare.html')
try {
  await writeFile(temp, document, { flag: 'wx' })
  await rename(temp, output)
} catch (error) {
  await unlink(temp).catch(() => {})
  throw error
}
console.log('已生成离线效果对比', output)
