// Assemble trusted, local ImageStride comparison pages. Never bundle the
// reports or their embedded photos into the app, installer or Git tree.
import { readFile, writeFile, realpath } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { relative, join, sep } from 'node:path'
const root = fileURLToPath(new URL('../../', import.meta.url))
const folder = await realpath(process.argv[2])
const path = relative(await realpath(root), folder)
if (!['release', '.local'].some((name) => path.startsWith(name + sep)))
  throw Error('请选择仓库内的本地测试或发布目录')
const candidates = [
  ['noise', '降噪', '同一张加噪样片，对比经典自动、DRUNet 和 NAFNet 的发丝及皮肤纹理。按住空格看带噪原图。'],
  ['light', '光影', '同一灯位比较经典窗影和 AI 深度窗影，最后一张采用冷暖双灯。'],
  ['lens', '景深', '对比自动对焦和远处对焦。观察发梢、肩部、草地与高光光斑。'],
  ['guard', '背景保护', '同一形变下比较墙面和线条。合成网格只测几何误差，人物蒙版质量另需人工检查。'],
  ['skin', '祛痘祛斑', '对比三种祛瑕方式。放大右脸颊和下巴，按住空格查看原图。'],
  ['marks', '保留痣', '观察脸颊上的深色小点。保护开关可以减少误修，请保留人工复核。'],
  ['complexion', '匀肤', '比较传统匀肤和 AI 65、100 档。注意鼻翼、脸颊及发际线的过渡。'],
  ['frequency', '磨皮', '比较中性灰平整、高低频磨皮和增加高频细节后的肤质。'],
  ['shape', '脸型', '逐个切换七种脸型。注意下颌、脸宽、眉眼和笑容。'],
  [
    'pose',
    '身形',
    'Lite 和 Heavy 在 13 张样片中分别有 7 张和 8 张可调整身形。点击 3031 查看瘦腰可用性差异。',
  ],
  [
    'group',
    '合照',
    '这里比较 YuNet 的整图与切片检测框。工作区还会验证关键点，合成网格最终可编辑头像从 2 增至 16。',
  ],
  ['background', '抠图', '对照切换底色后的发丝和衣领。右侧在精细模型基础上校正了边缘。'],
  [
    'strength',
    '超清强度',
    '同一张图缩小并压缩后再放大。35% 更柔和，65% 平衡，100% 更锐利，留意发丝和眼部纹理。',
  ],
  ['networks', '超清模型', '同一输入对比两种超清方法，QuickSRNet 偏向速度，Real-ESRGAN 更重视细节。'],
]
const reports = []
for (const card of candidates) {
  const file = join(folder, card[0] + '.html')
  const content = await readFile(file, 'utf8').catch((err) => {
    if (err.code !== 'ENOENT') throw err
  })
  if (!content) continue
  if (!content.includes('ImageStride') || !content.includes('data:image/'))
    throw Error('对照文件缺少离线图像 ' + file)
  reports.push(card)
}
if (!reports.length) throw Error('目录中没有可展示的对照报告')
const version = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version
const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>ImageStride ${version} · 本机效果对比</title>
<style>
*{box-sizing:border-box}
body{margin:0;display:grid;height:100dvh;grid-template-rows:auto 1fr auto;background:#16171a;color:#e8e8ea;font:13px/1.55 "Microsoft YaHei UI","Microsoft YaHei",system-ui,sans-serif;color-scheme:dark}
header,footer,nav,header>a,header>div{display:flex;align-items:center}
header{padding:0 20px;gap:18px;background:#1c1d20;border-bottom:1px solid #37393f}
header>div{flex:none;gap:7px;font-weight:650;letter-spacing:.6px;font-size:14px}
small{font-size:10px;letter-spacing:.5px;color:#a7aab2;font-variant-numeric:tabular-nums}
svg{flex:none}
nav{flex:auto;overflow:auto;white-space:nowrap;scrollbar-width:thin;gap:1px}
a{color:#c1c4cb;text-decoration:none;transition:color .12s}
a:hover{color:#fff}
nav a{padding:13px clamp(8px,1vw,18px) 11px;border-bottom:2px solid transparent}
nav a[aria-current=true]{color:#ffcf54;border-color:#ffcf54;background:linear-gradient(0deg,#ffcf5410,transparent)}
a:focus-visible{outline:2px solid #ffcf54;outline-offset:-4px}
header>a{font-size:12px;gap:6px;white-space:nowrap}
iframe{width:100%;height:100%;min-height:0;border:0;background:#191a1d}
footer{gap:16px;background:#1c1d20;padding:7px 20px;border-top:1px solid #38393d;color:#b6b9bf;font-size:12px}
footer span{flex:none;color:#ffcf54;font-variant-numeric:tabular-nums}
footer small{margin-left:auto;white-space:nowrap;font-size:11px}
@media(max-width:900px){header{padding:0 12px;gap:7px}header>div{font-size:12px}nav a{padding:10px 9px 8px}small{display:none}footer{padding:5px 10px;gap:7px;font-size:11px}}
@media(max-width:580px){header{display:grid;grid-template-columns:1fr auto;padding-top:8px;gap:0}nav{grid-row:2;grid-column:1/-1}header>a{grid-row:1;grid-column:2}footer{align-items:start}}
</style>
</head>
<body>
<header>
<div><svg width="24" height="20" viewBox="0 0 28 22"><path fill="#ffcf54" d="M0 21 11 1h6L6 21zm10 0L21 1h6L16 21z"/></svg>效果对比 <small>${version}</small></div>
<nav aria-label="效果类别">${reports.map(([key, title]) => '<a href="#' + key + '">' + title + '</a>').join('')}</nav>
<a target="_blank" rel="noopener" id="open">单独打开<svg fill="none" stroke="currentColor" width="14" height="14" viewBox="0 0 16 16"><path d="M7 3H2v11h11V9M8 8l6-6M9 2h5v5"/></svg></a>
</header>
<iframe title="本地效果报告"></iframe>
<footer><span></span><div aria-live="polite"></div><small>AI 合成样片　·　离线报告</small></footer>
<script>
const data=${JSON.stringify(reports)}
const frame=document.querySelector('iframe')
const tabs=Array.from(document.querySelectorAll('nav a'))
function select(){
 const index=Math.max(0,data.findIndex(row=>row[0]===location.hash.slice(1)))
 const [key,title,hint]=data[index]
 tabs.forEach((a,i)=>a.setAttribute('aria-current',String(i===index)))
 tabs[index].scrollIntoView({block:'nearest',inline:'nearest'})
 document.querySelector('footer span').textContent=String(index+1).padStart(2,'0')+' / '+data.length
 document.querySelector('footer div').textContent=hint
 document.title='ImageStride ${version} · '+title+'对比'
 document.getElementById('open').href=frame.src=key+'.html'
 frame.title=title+'效果报告'
 frame.onload=()=>frame.focus()
}
window.addEventListener('hashchange',select)
select()
</script>
</body></html>`
await writeFile(join(folder, 'index.html'), html)
console.log(reports.length + ' 组离线对照', folder)
