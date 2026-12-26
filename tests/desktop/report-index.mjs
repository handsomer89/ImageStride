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
  ['whole', '整套出片', '同一张内置 JPEG 分别应用红幕双人、高感婚宴和暖灯婚宴。检查肤色、五官、肩颈和上衣。'],
  ['garment', '衣物精修', '从自然褶皱到浅色提亮，再比较局部换色。放大衣领和袖口，观察布料纹理及背景。'],
  [
    'region',
    '替换与修复',
    '千问本地研究评估。手持花替换、移除模拟飞鸟、修复合成裂纹。可单独查看透明补片和选区。',
  ],
  [
    'exposure',
    '提亮半档',
    '像素蛋糕与 ImageStride 实机导出。把分隔线拖过白衣、云层和发梢，留意接近纯白的纹理。',
  ],
  ['under', '压暗半档', '同一张照片曝光 −0.50，重点检查头发和脸部的暗部层次。'],
  ['series', '多场景提亮', '用另一份内置拼图复验曝光 +1.00。包含逆光、白衬衣、皮肤和草地。'],
  [
    'preserve',
    '磨皮对照',
    '同一张样片的原尺寸实机导出。比较像素蛋糕脸部高低频磨皮 60、ImageStride 60 和保纹细调。',
  ],
  ['composition', '换景与物件', '同一底图的三种局部合成。观察天空、细碎发丝、脸部和左下角花饰。'],
  ['fringe', '发丝边缘', '三次换天空的开发对照。看发丝间和逆光处的蓝边，第三栏是当前实现。'],
  [
    'precision',
    'INT8 与 INT4',
    '同一张照片、同一指令和种子，比较三次换色。图中 GiB 表示本次 PyTorch 显存分配峰值。',
  ],
  ['layers', '透明合成', '比较整图与单独衣服两种输入。切换棋盘格、深浅底或原图底检查模型返回的透明图层。'],
  [
    'wardrobe',
    '服装换色',
    '千问图像 2.1 Turbo 研究评估。同一次换色结果分别融合 40%、70%、100%，检查衣料和轮廓。',
  ],
  ['harmonize', '色彩统一', '同一人像模拟暖光偏色和欠曝，比较仅曝光、色彩统一 75 和色彩统一 100。'],
  ['repair', '局部修复', '同一取样区域比较仿制图章、修补和智能消除。留意重复纹理和边缘过渡。'],
  ['portrait-finish', '人像精修', '从经典净肤开始，依次叠加淡纹与亮眼、眉唇修饰。按住空格看原图。'],
  ['presets', '预设', '用内置样片比较喜宴正红、暖灯纪实和仪式柔光。按住空格查看原片。'],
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
const previous = JSON.parse(
  await readFile(join(folder, 'previous.json'), 'utf8').catch((err) => {
    if (err.code !== 'ENOENT') throw err
    return '{}'
  }),
)
const reports = []
for (const card of candidates) {
  const file = join(folder, card[0] + '.html')
  const content = await readFile(file, 'utf8').catch((err) => {
    if (err.code !== 'ENOENT') throw err
  })
  if (!content) continue
  if (!content.includes('ImageStride') || !content.includes('data:image/'))
    throw Error('对照文件缺少离线图像 ' + file)
  const old = previous?.[card[0]]
  const archived = typeof old === 'string' && /^\d+\.\d+\.\d+$/.test(old)
  reports.push(archived ? [card[0], card[1], '历史参考 · ' + old + '　' + card[2]] : card)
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
body{margin:0;display:grid;height:100dvh;grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr) auto;background:#16171a;color:#e8e8ea;font:13px/1.55 "Microsoft YaHei UI","Microsoft YaHei",system-ui,sans-serif;color-scheme:dark}
footer,nav,header>a,.brand,.strip,.directory,button{display:flex;align-items:center}
header{display:grid;align-items:center;grid-template-columns:auto minmax(0,1fr) auto auto;padding:0 16px;gap:14px;background:#1c1d20;border-bottom:1px solid #37393f}
.brand{gap:7px;font-weight:650;letter-spacing:.6px;font-size:14px;white-space:nowrap}
small{font-size:10px;letter-spacing:.5px;color:#a7aab2;font-variant-numeric:tabular-nums}
svg{flex:none}
.strip{min-width:0;gap:3px}
nav{flex:1;min-width:0;overflow:auto;white-space:nowrap;scrollbar-width:none;gap:1px}
button,.directory{height:29px;background:#2a2b30;color:#e4e5e9;border:1px solid #3d3f46;border-radius:5px;justify-content:center;cursor:pointer}
button{flex:none;width:29px;padding:0}
button:disabled{opacity:.35;cursor:default}
button:enabled:hover,.directory:hover{color:#98d553;background:#373940}
.directory{position:relative;font-size:12px;white-space:nowrap;gap:7px;padding:0 9px}
.directory select{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer;font:inherit;color:#f1f1f2;background:#242529}
button:focus-visible,.directory:focus-within{outline:1px solid #98d553;outline-offset:2px}
body[data-single] button,body[data-single] .directory{display:none}
a{color:#c1c4cb;text-decoration:none;transition:color .12s}
a:hover{color:#fff}
nav a{padding:13px clamp(9px,.85vw,15px) 11px;border-bottom:2px solid transparent}
nav a[aria-current=true]{color:#98d553;border-color:#98d553;background:linear-gradient(0deg,#98d55310,transparent)}
a:focus-visible{outline:2px solid #98d553;outline-offset:-4px}
header>a{font-size:12px;gap:6px;white-space:nowrap}
iframe{width:100%;height:100%;min-width:0;min-height:0;border:0;background:#191a1d}
footer{gap:16px;background:#1c1d20;padding:7px 20px;border-top:1px solid #38393d;color:#b6b9bf;font-size:12px}
footer span{flex:none;color:#98d553;font-variant-numeric:tabular-nums}
footer small{margin-left:auto;white-space:nowrap;font-size:11px}
@media(max-width:900px){header{padding:0 12px;gap:9px}.brand{font-size:12px}nav a{padding:10px 9px 8px}small{display:none}footer{padding:5px 10px;gap:7px;font-size:11px}}
@media(max-width:640px){header{grid-template-columns:minmax(0,1fr) auto auto;padding:7px 10px 0;row-gap:3px}.strip{grid-row:2;grid-column:1/-1}.directory{height:26px;padding:0 6px}footer{align-items:start}}
</style>
</head>
<body${reports.length === 1 ? ' data-single' : ''}>
<header>
<div class="brand"><svg width="24" height="20" viewBox="0 0 28 22"><path fill="#98d553" d="M0 21 11 1h6L6 21zm10 0L21 1h6L16 21z"/></svg>效果对比 <small>${version}</small></div>
<div class="strip">
<button id="prev" aria-label="上一组" aria-controls="report"><svg width="16" height="16" viewBox="0 0 16 16"><path d="m10.5 3-5 5 5 5" stroke="currentColor" fill="none" stroke-width="1.5"/></svg></button>
<nav aria-label="效果类别">${reports.map(([key, title]) => '<a href="#' + key + '">' + title + '</a>').join('')}</nav>
<button id="next" aria-label="下一组" aria-controls="report"><svg width="16" height="16" viewBox="0 0 16 16"><path d="m5.5 3 5 5-5 5" stroke="currentColor" fill="none" stroke-width="1.5"/></svg></button>
</div>
<label class="directory">全部 ${reports.length} 组<svg width="12" height="12" viewBox="0 0 12 12"><path d="m2 4 4 4 4-4" stroke="currentColor" fill="none" stroke-width="1.5"/></svg>
<select id="jump" aria-label="全部对比组" aria-controls="report">${reports.map(([key, title], i) => '<option value="' + key + '">' + String(i + 1).padStart(2, '0') + '　' + title + '</option>').join('')}</select>
</label>
<a target="_blank" rel="noopener" id="open">单独打开<svg fill="none" stroke="currentColor" width="14" height="14" viewBox="0 0 16 16"><path d="M7 3H2v11h11V9M8 8l6-6M9 2h5v5"/></svg></a>
</header>
<iframe id="report" title="本地效果报告"></iframe>
<footer><span></span><div aria-live="polite"></div><small>本地样片　·　离线报告</small></footer>
<script>
const data=${JSON.stringify(reports)}
const frame=document.querySelector('iframe')
const tabs=Array.from(document.querySelectorAll('nav a'))
const jump=document.getElementById('jump')
const previous=document.getElementById('prev')
const next=document.getElementById('next')
function reveal(){
 tabs[jump.selectedIndex].scrollIntoView({block:'nearest',inline:'center'})
}
function go(index){
 if(data[index])location.hash=data[index][0]
}
previous.onclick=()=>go(jump.selectedIndex-1)
next.onclick=()=>go(jump.selectedIndex+1)
jump.onchange=()=>go(jump.selectedIndex)
window.addEventListener('resize',reveal)
frame.onload=()=>{
 if(!document.querySelector('header :focus-visible'))frame.focus()
}
function select(){
 const index=Math.max(0,data.findIndex(row=>row[0]===location.hash.slice(1)))
 const [key,title,hint]=data[index]
 tabs.forEach((a,i)=>a.setAttribute('aria-current',String(i===index)))
 jump.selectedIndex=index
 previous.disabled=index===0
 next.disabled=index===data.length-1
 previous.title=previous.disabled?'已是第一组':'上一组 · '+data[index-1][1]
 next.title=next.disabled?'已是最后一组':'下一组 · '+data[index+1][1]
 reveal()
 document.querySelector('footer span').textContent=String(index+1).padStart(2,'0')+' / '+data.length
 document.querySelector('footer div').textContent=hint
 document.title='ImageStride ${version} · '+title+'对比'
 document.getElementById('open').href=frame.src=key+'.html'
 frame.title=title+'效果报告'
}
window.addEventListener('hashchange',select)
select()
</script>
</body></html>`
await writeFile(join(folder, 'index.html'), html)
console.log(reports.length + ' 组离线对照', folder)
