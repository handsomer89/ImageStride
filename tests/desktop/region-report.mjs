// Build an offline viewer from region-edit's synthetic fixtures. Only read
// expected, direct files from that test workspace. Do not run any model.
// node tests/desktop/region-report.mjs .local/region-edit-xxxxxx
import assert from 'node:assert/strict'
import { lstat, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = await realpath(fileURLToPath(new URL('../../', import.meta.url)))
const dir = await realpath(process.argv[2])
assert.match(relative(root, dir).replaceAll('\\', '/'), /^\.local\/region-edit-[A-Za-z0-9]{6}$/)

async function load(name) {
  const path = join(dir, name)
  const file = await lstat(path)
  assert.ok(file.isFile() && file.size <= 16 * 1024 * 1024)
  assert.equal(await realpath(path), path)
  return readFile(path)
}
const fields = {
  flowers: ['手持花替换', '内置手持花样片。检查花朵、手指遮挡、握姿与白衬衫边缘。'],
  bird: ['移除飞鸟', '夏日样片上叠入模拟飞鸟。查看天空渐变与云层。'],
  wall: ['建筑修复', '在合成墙面上添加裂纹，另附一块完整材质作参考。检查板缝与光线连续性。'],
}
const results = JSON.parse((await load('measurements.json')).toString('utf8'))
assert.ok(Array.isArray(results) && results.length > 0 && results.length <= 3)
const runs = []
for (const { key, timing, stats, exported } of results) {
  assert.ok(typeof key === 'string' && Object.hasOwn(fields, key))
  const [title, note] = fields[key]
  const files = ['original', 'selection', 'result', 'export', 'patch']
  if (key !== 'flowers') files.push('clean')
  const images = {}
  for (const name of files) {
    const bytes = await load(key + '-' + name + '.png')
    assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
    images[name] = 'data:image/png;base64,' + bytes.toString('base64')
  }
  function summary(m) {
    assert.ok([m.selection, m.changed, m.protectedChanges].every(Number.isSafeInteger))
    let text =
      '选区 ' +
      m.selection.toLocaleString('zh-CN') +
      ' px　选区内变化 ' +
      m.changed.toLocaleString('zh-CN') +
      ' px　选区外变化 ' +
      m.protectedChanges +
      ' px'
    if (Number.isFinite(m.maeBefore) && Number.isFinite(m.maeAfter)) {
      text += '　模拟缺陷处平均通道误差 ' + m.maeBefore + ' → ' + m.maeAfter + ' / 255'
    }
    return text
  }
  runs.push({
    title,
    note,
    images,
    timing: String(timing).slice(0, 100),
    result: summary(stats),
    export: summary(exported),
  })
}

function viewer(records) {
  const el = (id) => document.getElementById(id)
  let record = records[0]
  const controls = el('controls')
  const frame = el('frame')
  const range = el('split')
  const show = el('show')
  const outline = el('outline')
  const clean = el('clean')
  const first = el('first')
  const second = el('second')
  const mask = el('mask')
  const buttons = []
  const fit = () => {
    const ratio = second.naturalWidth / second.naturalHeight
    if (!ratio) return
    const width = Math.min(el('stage').clientWidth - 12, (el('stage').clientHeight - 12) * ratio)
    frame.style.width = width + 'px'
    frame.style.height = width / ratio + 'px'
  }
  new ResizeObserver(fit).observe(el('stage'))
  second.onload = fit
  function update() {
    const patch = show.value === 'patch'
    const usingClean = !!record.images.clean && clean.checked
    first.src = usingClean ? record.images.clean : record.images.original
    second.src = record.images[show.value]
    mask.src = record.images.selection
    mask.hidden = patch || !outline.checked
    first.hidden = patch
    clean.disabled = patch
    el('clean-label').hidden = !record.images.clean
    outline.disabled = patch
    range.disabled = patch
    frame.classList.toggle('single', patch)
    el('stats').textContent = patch
      ? '棋盘格代表透明。此图层按原照片区域登记，成片只显示选区覆盖处。'
      : record[show.value]
    el('left').textContent = usingClean ? '未加缺陷' : '原图'
    el('right').textContent = show.selectedOptions[0].textContent
    el('hint').textContent = record.note
    el('timing').textContent = record.timing
    slide()
  }
  function slide() {
    frame.style.setProperty('--cut', range.value + '%')
  }
  function select(row) {
    record = row
    buttons.forEach((btn, i) => btn.setAttribute('aria-pressed', String(records[i] === row)))
    outline.checked = clean.checked = false
    range.value = 50
    update()
  }
  records.forEach((row) => {
    const button = document.createElement('button')
    button.textContent = row.title
    button.onclick = () => select(row)
    el('tabs').append(button)
    buttons.push(button)
  })
  range.oninput = slide
  controls.onchange = (e) => {
    if (e.target !== range) update()
  }
  function move(e) {
    const box = frame.getBoundingClientRect()
    range.value = Math.round((100 * (e.clientX - box.left)) / box.width)
    slide()
  }
  frame.onpointerdown = (e) => {
    if (!e.isPrimary || e.button !== 0 || range.disabled) return
    frame.setPointerCapture(e.pointerId)
    move(e)
  }
  frame.onpointermove = (e) => {
    if (frame.hasPointerCapture(e.pointerId)) move(e)
  }
  frame.ondblclick = () => {
    range.value = 50
    slide()
  }
  select(records[0])
}

const data = JSON.stringify(runs).replaceAll('<', '\\u003c')
const html = `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'">
<title>ImageStride · 局部重绘对比</title>
<style>
* { box-sizing:border-box }
body { margin:0;background:#151619;color:#dedfe1;color-scheme:dark;font:13px/1.6 "Microsoft YaHei",sans-serif;min-height:100dvh;display:flex;flex-direction:column }
header,#controls,footer,#tabs {display:flex;align-items:center;flex-wrap:wrap;gap:10px}
header,#controls,footer {padding:10px 18px;background:#202125}
header{border-bottom:1px solid #393b40}
#controls {gap:16px}
#controls label {display:flex;align-items:center;gap:5px}
button,select {border:1px solid #404248;border-radius:5px;background:#2c2e32;color:inherit;font:inherit;padding:5px 10px;cursor:pointer}
button[aria-pressed=true] {background:#314127;border-color:#54683d;color:#a6e468}
button:focus-visible,select:focus-visible,input:focus-visible {outline:2px solid #a6e468}
input {accent-color:#98d553}
#timing{font-size:12px;margin-left:auto;color:#c6c9d2}
#stage {position:relative;flex:1;min-height:320px;display:grid;place-items:center;background:#111214;overflow:hidden}
#frame {position:absolute;overflow:hidden;touch-action:none;cursor:ew-resize;user-select:none;background:conic-gradient(#303236 25%,#202125 0 50%,#303236 0 75%,#202125 0) 0 0/18px 18px}
img {position:absolute;inset:0;display:block;width:100%;height:100%;pointer-events:none}
#second {clip-path:inset(0 0 0 var(--cut))}
#frame:after {position:absolute;content:"";left:var(--cut);width:2px;background:#fff;inset-block:0;box-shadow:0 0 5px #000b}
#frame.single {cursor:default}
#frame.single #second {clip-path:none}
#frame.single:after,#frame.single #left,[hidden]{display:none!important}
#left,#right {position:absolute;top:10px;padding:4px 8px;border-radius:5px;background:#111b;color:#fff}
#left{left:10px}
#right{right:10px}
#split {flex:1;min-width:110px}
#stats {padding:10px 18px;color:#b4e381}
footer {justify-content:space-between;font-size:12px;color:#b9bec6}
@media(max-width:640px){header,#controls,footer,#stats{padding:8px}#controls,#tabs{gap:6px}#timing{margin-left:0}button,select{padding:4px 7px}}
</style>
<header><strong>局部重绘</strong><nav id="tabs" aria-label="对照样片"></nav><span id="timing"></span></header>
<div id="controls">
<select id="show" aria-label="对照结果"><option value="export">原尺寸导出</option><option value="result">生成预览</option><option value="patch">透明补片</option></select>
<label><input type="checkbox" id="outline">叠加选区</label>
<label id="clean-label"><input type="checkbox" id="clean">左侧看未加缺陷图</label>
<input type="range" min="0" max="100" id="split" aria-label="对比分隔线"></div>
<div id="stage"><div id="frame"><img id="first" alt="原片"><img id="second" alt="修图结果"><img id="mask" alt="选区"><span id="left"></span><span id="right"></span></div></div>
<div id="stats" aria-live="polite"></div>
<footer><span id="hint"></span><span>拖动分隔线对比　·　双击居中　·　固定种子 42　·　768 档</span></footer>
<script>(${viewer.toString()})(${data})</script>
</html>`
const temporary = join(dir, randomUUID() + '.tmp')
await writeFile(temporary, html, { flag: 'wx' })
await rename(temporary, join(dir, 'compare.html'))
console.log('已生成局部重绘对照', join(dir, 'compare.html'))
