// node tests/desktop/layer-report.mjs .local/qwen-lab .local/qwen-lab/layers.html
// Preserve the four original PNG payloads. Only the viewer composites backgrounds.
import { randomUUID } from 'node:crypto'
import { readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'

const [, , input, output] = process.argv
if (!input || !output || !/^[\p{L}\p{N}._ -]+\.html$/iu.test(basename(output)))
  throw Error('请指定样片目录与 HTML 输出文件')
const root = await realpath(fileURLToPath(new URL('../../', import.meta.url)))
async function localFolder(path) {
  const folder = await realpath(path)
  const pathFromRoot = relative(root, folder)
  if (!['.local', 'release'].some((name) => pathFromRoot === name || pathFromRoot.startsWith(name + sep)))
    throw Error('仅支持仓库内的 .local 或 release 目录')
  return folder
}
const source = await localFolder(input)
const target = join(await localFolder(dirname(output)), basename(output))
async function load(name) {
  const path = await realpath(join(source, name + '.png'))
  if (dirname(path) !== source) throw Error('图片必须位于样片目录内')
  const bytes = await readFile(path)
  const { width, height, data } = PNG.sync.read(bytes)
  if (width !== 768 || height !== 512) throw Error(name + ' 应为 768 × 512 像素')
  return { data, src: 'data:image/png;base64,' + bytes.toString('base64') }
}
const original = await load('input-orig').catch((error) => {
  if (error.code !== 'ENOENT') throw error
  return load('input-mask')
})
const shirt = await load('input-isolated')
const full = await load('insertion-shirt')
const isolated = await load('insertion-isolated')
let area = 0
for (let i = 3; i < shirt.data.length; i += 4) {
  if (original.data[i] !== 255) throw Error('参照原图必须全不透明')
  if (shirt.data[i] > 127) area++
}
if (!area || !shirt.data.some((n, i) => i % 4 === 3 && n === 0)) throw Error('缺少有效的衣服输入区域')
function measure(image) {
  let intersection = 0
  let excess = 0
  for (let i = 3; i < image.data.length; i += 4) {
    if (image.data[i] <= 127) continue
    if (shirt.data[i] > 127) intersection++
    if (shirt.data[i] === 0) excess++
  }
  return { intersection, excess }
}

const format = (n) => n.toLocaleString('zh-CN')
function metric(label, n) {
  return `<div><dt>${label}</dt><dd>${format(n)} <small>像素</small></dd></div>`
}
function result(label, image) {
  const { intersection, excess } = measure(image)
  console.log(label, { intersection, excess })
  return `<article>
  <h2>${label}<small>原始 RGBA</small></h2>
  <div class="preview"><img src="${image.src}" alt="${label}时模型返回的透明图层"></div>
  <dl>${metric('与衣服重合', intersection)}${metric('衣服外多余', excess)}</dl>
</article>`
}
const html = `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>ImageStride · 透明图层对比</title>
<style>
*{box-sizing:border-box}
:root{color-scheme:dark;--gold:#98d553;--line:#37393f;--muted:#b2b5bd;--grid:conic-gradient(#454850 25%,#33363c 0 50%,#454850 0 75%,#33363c 0) 0/20px 20px}
body{margin:0;background:#17181b;color:#eeeef0;font:14px/1.6 "Microsoft YaHei UI","Microsoft YaHei",system-ui,sans-serif}
main{max-width:2400px;margin:auto;padding:clamp(14px,2vw,36px)}
header,section,h2,dl,.modes,button,.brand{display:flex;align-items:center}
header,section,h2,dl{justify-content:space-between;gap:12px}
header,section{flex-wrap:wrap}
.brand{gap:9px;font-weight:600;color:var(--gold);font-size:13px}
.brand:before{content:"";width:6px;height:16px;background:currentColor;box-shadow:9px 0 currentColor;margin:0 11px 0 4px;transform:skew(-30deg)}
h1,h2,p,dl,dd{margin:0}
h1{font-size:clamp(21px,1.8vw,30px);font-weight:600;margin-top:4px}
header p{text-align:right;font-size:13px}
small,dt,footer,section p{color:var(--muted)}
small,dt{font-size:12px;font-weight:400}
section{margin:20px 0 14px}
.modes{gap:2px;background:#101113;padding:4px;border-radius:8px}
button{color:#dedfe4;background:transparent;border:1px solid transparent;border-radius:5px;gap:6px;cursor:pointer;font:inherit;font-size:13px;justify-content:center;padding:5px 11px}
button:hover{background:#303238}
button[aria-pressed=true]{background:#37393e;color:var(--gold)}
button:focus-visible{outline:2px solid var(--gold);outline-offset:1px}
.modes button:before{content:"";width:13px;height:13px;border:1px solid #797c84;border-radius:3px}
[data-mode="grid"]:before,.preview{background:var(--grid)}
[data-mode="dark"]:before,[data-bg="dark"] .preview{background:#0c0d0f}
[data-mode="light"]:before,[data-bg="light"] .preview{background:#fafafa}
[data-mode="photo"]:before,[data-bg="photo"] .preview{background:var(--photo) center/cover}
.grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:clamp(10px,1.1vw,19px)}
article{border:1px solid var(--line);border-radius:10px;overflow:hidden;background:#212226}
h2{font-weight:600;font-size:15px;padding:12px 15px}
.preview{aspect-ratio:3/2}
img:not([hidden]){display:block;width:100%;height:100%}
dl{padding:12px 15px}
dd{font:600 clamp(17px,1.4vw,22px)/1.5 system-ui;font-variant-numeric:tabular-nums}
#input{border-color:#4b4d56}
footer{font-size:13px;margin-top:20px;border-top:1px solid var(--line);padding-top:14px;line-height:1.9}
strong{color:#e6e7ea;font-weight:600}
@media(max-width:900px){header p{text-align:left}h2,dl{padding:10px;gap:6px}button{padding:5px 8px}}
@media(max-width:780px){.grid{grid-template-columns:1fr;max-width:550px;margin:auto}section{position:sticky;top:0;background:#17181b;padding:8px 0;margin:9px 0}.modes{margin:auto}section p{display:none}footer{line-height:1.7}}
@media(max-width:440px){header p{font-size:12px}.modes{width:100%}.modes button{flex:1;padding:7px 2px;white-space:nowrap}.modes button:before{display:none}}
</style>
</head><body data-bg="grid">
<main>
<header><div><div class="brand">ImageStride</div><h1>服装换色 · 透明图层</h1></div>
<p>千问图像 2.1 Turbo INT8　·　非商用研究评估<br><small>内置样片　768 × 512 像素　·　种子 42</small></p></header>
<section>
<p>要求只返回蓝色衬衫图层。切换底色检查衣领、发丝和肩线。</p>
<div class="modes" role="group" aria-label="图层底色">
<button data-mode="grid" aria-pressed="true">棋盘格</button>
<button data-mode="dark" aria-pressed="false">深色底</button>
<button data-mode="light" aria-pressed="false">浅色底</button>
<button data-mode="photo" aria-pressed="false">原图底</button>
</div>
</section>
<div class="grid">
<article>
<h2><span id="title">原图</span><small>输入参考</small></h2>
<div class="preview"><img id="photo" src="${original.src}" alt="原图中的白衬衫人像"><img hidden id="shirt" src="${shirt.src}" alt="用于统计及单独输入的透明衣服图层"></div>
<dl>${metric('衣服参照区域', area)}<div><dt hidden>输入切换</dt><dd><button id="input" aria-pressed="false" aria-controls="photo shirt">查看衣服输入</button></dd></div></dl>
</article>
${result('整图输入', full)}
${result('仅衣服输入', isolated)}
</div>
<footer>
<p><strong>统计方法</strong>　按透明衣服输入与模型输出的同一坐标计数。两者的 Alpha 均大于 127 时计入重合。输入 Alpha 为 0 且输出大于 127 时计入多余。</p>
<p><strong>阅读提示</strong>　两份输出均保留原始 RGBA，未再裁切或修边。多余像素为 0 仍可能有半透明色边。统计只描述这张样片的覆盖范围，无法衡量颜色、纹理或其他照片的表现。</p>
</footer>
</main>
<script>
const original=document.querySelector('#photo')
document.body.style.setProperty('--photo','url("'+original.src+'")')
const buttons=document.querySelectorAll('[data-mode]')
for(const button of buttons) button.onclick=()=>{
  document.body.dataset.bg=button.dataset.mode
  for(const item of buttons) item.setAttribute('aria-pressed',String(button===item))
}
const toggle=document.querySelector('#input')
toggle.onclick=()=>{
  original.hidden=!original.hidden
  document.querySelector('#shirt').hidden=!original.hidden
  document.querySelector('#title').textContent=original.hidden?'透明衣服输入':'原图'
  toggle.setAttribute('aria-pressed',String(original.hidden))
  toggle.textContent=original.hidden?'返回原图':'查看衣服输入'
}
</script>
</body></html>`
const temp = target + '.' + randomUUID() + '.tmp'
await writeFile(temp, html, { flag: 'wx' })
try {
  await rename(temp, target)
} finally {
  await unlink(temp).catch(() => {})
}
console.log('透明图层对比', target)
