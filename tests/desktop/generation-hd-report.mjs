// node --experimental-strip-types tests/desktop/generation-hd-report.mjs .local/generation-hd-...
// Generated synthetic benchmark folders only. No models, browser or network.
import { readFile, writeFile, realpath, stat } from 'node:fs/promises'
import { relative, join, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { PNG } from 'pngjs'
import { generationBox } from '../../src/engine/generation/quality.ts'
import { patchBounds } from '../../src/engine/generation/patch.ts'

const root = fileURLToPath(new URL('../../.local/', import.meta.url))
const folders = process.argv.slice(2)
assert.ok(folders.length > 0, '请传入 generation-hd 生成的隔离目录')
const dirs = []
for (const dir of folders) {
  const path = await realpath(dir)
  assert.equal(relative(await realpath(root), path), basename(path))
  assert.match(basename(path), /^generation-hd-[a-zA-Z0-9_-]+$/)
  dirs.push(path)
}
async function exists(dir, name) {
  const path = await realpath(join(dir, name)).catch(() => null)
  if (!path) return false
  assert.equal(dirname(path), dir)
  assert.equal(basename(path), name)
  const limit = name === 'wall.png' || name === 'clean.png' ? 192 : 100
  assert.ok((await stat(path)).size <= limit * 1024 * 1024)
  return true
}
async function image(dir, name) {
  assert.ok(await exists(dir, name))
  const bytes = await readFile(join(dir, name))
  const w = bytes.readUInt32BE(16), h = bytes.readUInt32BE(20)
  assert.ok(w > 0 && h > 0 && w <= 16384 && h <= 16384 && w*h <= 64000000)
  return PNG.sync.read(bytes)
}
const source = dirs[0]
const clean = await image(source, 'clean.png'),
  wall = await image(source, 'wall.png')
assert.ok((wall.width === 4992 && wall.height === 3328) || (wall.width === 8256 && wall.height === 5504))
assert.deepEqual([clean.width,clean.height], [wall.width, wall.height])
const at = (dir, name) => relative(source, join(dir, name)).replaceAll('\\', '/')
const options = [
  { name: '带裂纹的输入', src: 'wall.png', w: wall.width, h: wall.height, full: true },
  { name: '未损坏参照', src: 'clean.png', w: clean.width, h: clean.height, full: true },
]
const stats = []
let frame
function score(result, mask, box) {
  let damage = 0,
    context = 0,
    error = 0,
    rest = 0,
    base = 0
  const { width: w, height: h, data } = result
  const originX = box.x * wall.width,
    originY = box.y * wall.height
  const sx = w / (box.w * wall.width),
    sy = h / (box.h * wall.height)
  const crop = patchBounds(box, wall)
  for (let y = crop.top; y < crop.top + crop.height; y++) {
    const j = Math.floor(((y + 0.5) * mask.height) / wall.height) * mask.width
    const v = Math.max(0, Math.min(h - 1, (y + 0.5 - originY) * sy - 0.5))
    const top = Math.floor(v),
      bottom = Math.min(h - 1, top + 1),
      dy = v - top
    for (let x = crop.left; x < crop.left + crop.width; x++) {
      const m = j + Math.floor(((x + 0.5) * mask.width) / wall.width)
      if (mask.alpha[m] === 0) continue
      const u = Math.max(0, Math.min(w - 1, (x + 0.5 - originX) * sx - 0.5))
      const left = Math.floor(u),
        right = Math.min(w - 1, left + 1),
        dx = u - left
      const p = 4 * (y * wall.width + x)
      let diff = 0,
        original = 0
      for (let c = 0; c < 3; c++) {
        const a = data[4 * (top * w + left) + c] * (1 - dx) + data[4 * (top * w + right) + c] * dx
        const b = data[4 * (bottom * w + left) + c] * (1 - dx) + data[4 * (bottom * w + right) + c] * dx
        diff += Math.abs(clean.data[p + c] - (a * (1 - dy) + b * dy))
        original += Math.abs(clean.data[p + c] - wall.data[p + c])
      }
      if (original) {
        damage++
        error += diff
        base += original
      } else {
        context++
        rest += diff
      }
    }
  }
  const round = (n) => Math.round(n * 100) / 100
  return {
    damagedPixels: damage,
    sourceMAE: round(base / damage / 3),
    repairMAE: round(error / damage / 3),
    intactMAE: round(rest / context / 3),
  }
}

for (const dir of dirs) {
  assert.ok(await exists(dir, 'measurements.json'))
  const records = JSON.parse(await readFile(join(dir, 'measurements.json'), 'utf8'))
  const map = await image(dir, 'mask.png')
  const mask = {
    width: map.width,
    height: map.height,
    alpha: Uint8Array.from({ length: map.width * map.height }, (_, i) => map.data[i * 4 + 3]),
  }
  const box = generationBox(mask, 'restore', wall)
  const target = patchBounds(box, wall)
  if (frame) assert.deepEqual(target, frame, '两次验收的选区不对齐，请分开评估')
  frame = target
  for (const row of records) {
    const { level } = row
    assert.match(level, /^(512|768|1024|1280|1536)$/)
    for (const [variant, title] of [
      ['native', '千问原生'],
      ['enhanced', '分块超分'],
    ]) {
      const name = level + '-' + variant + '.png'
      if (!(await exists(dir, name))) continue
      const picture = await image(dir, name)
      if (row.target) assert.equal(row.target, target.width + ' × ' + target.height)
      const note = level + ' · ' + title + (row.preserve && variant === 'enhanced' ? ' · 保留细纹' : '')
      const measurements = score(picture, mask, box)
      const changes = variant === 'native' ? row.nativeChanges : row.hdChanges
      const item = { name: note, src: at(dir, name), w: picture.width, h: picture.height }
      options.push(item)
      stats.push({
        ...item,
        ...measurements,
        seconds: Math.round(row.elapsedMs / 100) / 10,
        outside: changes?.outside ?? null,
        model:
          variant === 'native'
            ? ''
            : (row.model?.split('\n').find((line) => /Real-ESRGAN|QuickSRNet/.test(line)) ?? ''),
      })
    }
  }
  if (await exists(dir, 'full-resolution.png'))
    options.push({
      name: '原尺寸合成',
      src: at(dir, 'full-resolution.png'),
      w: wall.width,
      h: wall.height,
      full: true,
    })
}
assert.ok(stats.length >= 2, '没有足够的原生和超分对照文件')
const data = JSON.stringify({ frame, stats, options }).replaceAll('<', '\\u003c')
const html = String.raw`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline';script-src 'unsafe-inline'">
<title>ImageStride · 相机尺寸细节对照</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#121416;color:#f1f2ee;font:14px/1.55 system-ui,'Microsoft YaHei',sans-serif}
main{max-width:1380px;margin:auto;padding:24px}h1{font-weight:600;font-size:23px;margin:0}h1 small{color:#a9de77;font-weight:600;font-size:14px}p,small{color:#bdc3ca}p{margin:5px 0 14px}
header,footer{display:flex;gap:12px;align-items:center;flex-wrap:wrap}select,button{background:#252a2d;border:1px solid #4a4f53;padding:7px 10px;border-radius:6px;color:inherit}
button{cursor:pointer}button:hover,select:focus{border-color:#ace378}
header output{margin-left:auto}#view{height:min(63vh,740px);min-height:320px;border-radius:9px;overflow:hidden;position:relative;margin:13px 0;background:#090a0b;cursor:grab;touch-action:none}
.half{position:absolute;inset:0;overflow:hidden}img{position:absolute;max-width:none;pointer-events:none;user-select:none}
#bar{position:absolute;inset:0 auto 0 50%;width:2px;background:#b6ee80;pointer-events:none}
#bar:after{content:'↔';position:absolute;top:45%;left:-16px;background:#b6ee80;color:#151815;border-radius:50%;height:34px;width:34px;text-align:center;line-height:32px;font-weight:bold;font-size:18px}
#divider{flex:1;accent-color:#ace378}section{overflow:auto}table{width:100%;border-collapse:collapse;margin:18px 0 10px}
td,th{white-space:nowrap;text-align:right;border-bottom:1px solid #293034;padding:7px 10px;font-variant-numeric:tabular-nums}
td:first-child,th:first-child{text-align:left}th{color:#b0db88;font-size:12px}
</style><main>
<h1>生成分辨率与超分细节 <small>ImageStride · 本机对照</small></h1>
<p id="caption"></p>
<header><label>左 <select id="left"></select></label><label>右 <select id="right"></select></label>
<button id="fit">适应</button><button id="one">100%</button><button id="two">200%</button><output id="zoom"></output></header>
<div id="view"><div class="half"><img id="a" alt="左侧取景"></div><div class="half" id="clip"><img id="b" alt="右侧取景"></div><div id="bar"></div></div>
<footer>对比位置<input id="divider" aria-label="对比位置" type="range" min="0" max="100" value="50"><small>拖动画面平移 · 滚轮缩放 · 双击复位</small></footer>
<section><table><thead><tr><th>方案</th><th>实际像素</th><th>裂纹误差 ↓</th><th>完好砖面误差 ↓</th><th>预览选区外改动</th><th>生成用时</th><th>后续超分</th></tr></thead><tbody id="rows"></tbody></table></section>
<p>在同一原片取景内，将合成前的原生和超分结果按像素中心双线性映射到原片坐标，分别计算裂纹和选区内完好砖面相对未损坏参照的 RGB 平均绝对误差。越低表示越接近该合成测试底图。生成时间含原片准备，超分时间另计。该对照不能衡量真实照片中新增纹理的真实性。</p>
</main><script>
const {frame,stats,options}=${data}
const el=id=>document.getElementById(id)
const view=el('view'),left=el('left'),right=el('right'),slider=el('divider')
el('caption').textContent='合成砖墙 4992 × 3328 · 同一选区、种子 42 · 取景目标 '+frame.width+' × '+frame.height+' · 原裂纹误差 '+stats[0].sourceMAE+' / 255'
for(const s of stats){
 const tr=document.createElement('tr')
 for(const x of [s.name,s.w+' × '+s.h,s.repairMAE,s.intactMAE,s.outside??'未测',s.seconds+' 秒',s.model||'—']){
   const td=document.createElement('td');td.textContent=x;tr.append(td)
 }
 el('rows').append(tr)
}
options.forEach((s,i)=>{for(const select of [left,right])select.add(new Option(s.name+' · '+s.w+' × '+s.h,i))})
left.value=2;right.value=options.findLastIndex(s=>!s.full)
let scale=1,x=0,y=0,drag
function paint(){
 for(const [select,img] of [[left,el('a')],[right,el('b')]]){
  const s=options[select.value];if(img.getAttribute('src')!==s.src)img.src=s.src
  const w=s.full?s.w:frame.width,h=s.full?s.h:frame.height
  img.style.width=w*scale+'px';img.style.height=h*scale+'px'
  img.style.left=view.clientWidth/2+x-(frame.width/2+(s.full?frame.left:0))*scale+'px'
  img.style.top=view.clientHeight/2+y-(frame.height/2+(s.full?frame.top:0))*scale+'px'
 }
 el('bar').style.left=slider.value+'%';el('clip').style.clipPath='inset(0 0 0 '+slider.value+'%)'
 el('zoom').textContent=Math.round(scale*devicePixelRatio*100)+'%'
}
function reset(z){x=0;y=0;scale=z?z/devicePixelRatio:Math.min(view.clientWidth/frame.width,view.clientHeight/frame.height);paint()}
left.onchange=right.onchange=slider.oninput=paint
el('fit').onclick=view.ondblclick=()=>reset();el('one').onclick=()=>reset(1);el('two').onclick=()=>reset(2)
view.onpointerdown=e=>{view.setPointerCapture(e.pointerId);drag={x:e.clientX-x,y:e.clientY-y,divider:Math.abs(e.clientX-view.getBoundingClientRect().left-view.clientWidth*slider.value/100)<20}}
view.onpointermove=e=>{if(!drag)return;if(drag.divider)slider.value=(e.clientX-view.getBoundingClientRect().left)*100/view.clientWidth;else{x=e.clientX-drag.x;y=e.clientY-drag.y}paint()}
view.onlostpointercapture=()=>{drag=null}
view.onwheel=e=>{e.preventDefault();scale=Math.max(.1,Math.min(4,scale*(e.deltaY>0 ? .88 : 1.14)));paint()}
window.onresize=paint;reset(1)
</script></html>`
await writeFile(join(source, 'quality.json'), JSON.stringify(stats, null, 2))
await writeFile(join(source, 'quality.html'), html)
console.table(stats)
console.log(join(source, 'quality.html'))
