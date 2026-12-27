// Two isolated catalogs, one set of built-in images, no model downloads.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, readFile, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import { prime } from './model-cache.mjs'
import { expect, root, session, readRenderer } from './session.mjs'
import { definition } from '../../desktop/models/manifest.cjs'

const models = ['pose-lite', 'pose-heavy']
const actions = { 一键瘦身: 65, 瘦腰: 55, 瘦腿: 45, 长腿: 35 }
async function run() {
  const local = join(root, '.local', 'pose-report')
  await mkdir(local, { recursive: true })
  assert.equal(relative(await realpath(root), await realpath(local)), join('.local', 'pose-report'))
  const work = await mkdtemp(join(local, 'run-'))
  console.log('pose comparison', work)
  for (const model of models) await capture(model, work)
  await report(work)
}

async function capture(model, work) {
  const profile = join(work, model)
  await prime(profile, ['face', model])
  const dir = join(work, model + '-png')
  await session({ work, profile }, async ({ app, page, btn, panel, canvas, numeric, savePng }) => {
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]
      w.webContents.setBackgroundThrottling(false)
      w.hide()
    })
    const saved = page.getByText('已保存到本机', { exact: true })
    await expect(saved).toBeVisible()
    const photos = await page.evaluate(async () => {
      const lib = await window.imageStride.load()
      if (lib.active !== 'demo' || lib.projects.length !== 1) throw Error('只允许对内置样片运行')
      return lib.projects[0].photos.map(({ name, width, height, sample }) => ({
        name,
        width,
        height,
        sample,
      }))
    })
    assert.equal(photos.length, 13)
    photos.forEach(({ name, sample }, i) => {
      assert.equal(name, 'IMG_' + (3021 + i) + '.JPG')
      assert.equal(sample, [0, 1, -1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11][i])
    })
    const version = await app.evaluate(({ app }) => app.getVersion())
    const device = await readRenderer(page)
    const modelInfo = definition(model)
    const data = { model, version, device, sha256: modelInfo.sha256, bytes: modelInfo.bytes, rows: [] }
    const status = page.locator('.pt-status')
    const preview = async () =>
      Buffer.from(await canvas.evaluate((c) => c.toDataURL('image/png').split(',')[1]), 'base64')
    // Some poses pass shoulder detection but fail every geometry guard.
    // With no slider, no edit (or landmarks) is persisted. Listen to that
    // transient result too; never modify worker requests or returned data.
    await page.evaluate(() => {
      window.Worker = class extends Worker {
        constructor(...args) {
          super(...args)
          this.addEventListener('message', ({ data }) => {
            if (Array.isArray(data?.bodies)) window.__poseFrame = structuredClone(data.bodies)
          })
        }
      }
    })
    for (const { name, width, height } of photos) {
      await page.evaluate(() => {
        delete window.__poseFrame
      })
      await btn(name).click()
      await expect(page.locator('.isv-meta')).toContainText(name)
      await expect(canvas).toBeVisible()
      if (!data.rows.length) await panel('人像')
      await expect(btn('算法·模型选择')).toHaveAccessibleDescription(
        model === 'pose-lite' ? /轻量姿态/ : /精细姿态/,
      )
      await expect(status).toHaveAccessibleDescription(/\d+ 个姿态$/)
      const text = await status.innerText()
      assert.match(text, /GPU|CPU/)
      const count = Number((await status.getAttribute('aria-description')).match(/(\d+) 个姿态/)[1])
      const bodies = await page.evaluate(() => window.__poseFrame)
      assert.equal(bodies?.length, count, name + ' 识别计数与关键点不一致')
      const original = await preview()
      const source = PNG.sync.read(original)
      assert.deepEqual([source.width, source.height], [width, height])
      const file = join(work, name.slice(0, -4) + '.png')
      if (model === models[0]) await writeFile(file, original)
      else
        assert.ok(source.data.equals(PNG.sync.read(await readFile(file)).data), name + ' 两组原图像素不一致')
      const controls = []
      if (await btn('全身美型').count()) {
        await btn('全身美型').click()
        controls.push(
          ...(await page
            .locator('section.fold')
            .filter({ has: btn('全身美型') })
            .locator('.pt-part input[type=range]')
            .evaluateAll((xs) => xs.map((x) => x.getAttribute('aria-label')))),
        )
        assert.ok(controls.length > 0 && controls.length <= 17)
      }
      const supported = Object.entries(actions).filter(([key]) => controls.includes(key))
      const outputs = {}
      async function exportResult(key) {
        const id = name.slice(0, -4) + '-' + key
        const output = await savePng(dir, id)
        const canvasPixels = PNG.sync.read(await preview()).data
        assert.deepEqual([output.width, output.height], [width, height])
        assert.ok(output.data.equals(canvasPixels), model + ' ' + id + ' 预览和成片不同')
        assert.ok(!output.data.equals(source.data), model + ' ' + id + ' 调整没有改变像素')
        outputs[key] = id + '.png'
      }
      for (const [key, value] of supported) {
        await numeric(key, value)
        await exportResult(key)
        await numeric(key, 0)
        await expect.poll(async () => PNG.sync.read(await preview()).data.equals(source.data)).toBe(true)
      }
      if (supported.length > 1) {
        for (const [key, value] of supported) await numeric(key, value)
        await exportResult('组合')
      } else if (supported.length === 1) outputs['组合'] = outputs[supported[0][0]]
      if (supported.length) {
        await expect(saved).toBeVisible()
        const persisted = await page.evaluate(async (name) => {
          const lib = await window.imageStride.load()
          const photo = lib.projects[0].photos.find((p) => p.name === name)
          return photo.edit.portrait?.landmarks?.bodies
        }, name)
        assert.deepEqual(persisted, bodies)
      }
      for (const b of bodies) assert.equal(b.length, 33)
      const row = { name, width, height, engine: text.split(/\s+/)[0], count, controls, outputs, bodies }
      data.rows.push(row)
      console.log(model, name, count, bodies.length, controls.length, Object.keys(outputs).join(' / '))
      await writeFile(join(work, model + '.json'), JSON.stringify(data, null, 2))
    }
  })
}
const names = {
  0: '鼻尖',
  11: '左肩',
  12: '右肩',
  13: '左肘',
  14: '右肘',
  15: '左腕',
  16: '右腕',
  23: '左髋',
  24: '右髋',
  25: '左膝',
  26: '右膝',
  27: '左踝',
  28: '右踝',
}
const captions = [
  '侧身站立',
  '仰头近景',
  '回眸半身',
  '手捧鲜花',
  '笑脸半身',
  '卧姿抬臂',
  '空景',
  '侧身坐姿',
  '正面特写',
  '背身行走',
  '仰拍转身',
  '麦穗遮挡',
  '侧脸近景',
]

function points(bodies) {
  return bodies.map((body) =>
    Object.fromEntries(
      Object.keys(names)
        .filter((id) => {
          const p = body[id]
          return p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1 && p.visibility >= 0.6
        })
        .map((id) => [id, body[id]]),
    ),
  )
}

function distances(a, b, width, height) {
  // Don't assume body order identifies a person in group photos.
  if (a.length !== 1 || b.length !== 1) return []
  return Object.keys(a[0])
    .filter((i) => b[0][i])
    .map((i) => {
      const p = a[0][i],
        q = b[0][i]
      return { name: names[i], px: Math.hypot((p.x - q.x) * width, (p.y - q.y) * height) }
    })
    .sort((u, v) => v.px - u.px)
}

function difference(a, b, heat) {
  const { width, height } = a
  assert.deepEqual([b.width, b.height], [width, height])
  let changed = 0,
    strong = 0
  for (let i = 0; i < a.data.length; i += 4) {
    const delta = Math.max(
      Math.abs(a.data[i] - b.data[i]),
      Math.abs(a.data[i + 1] - b.data[i + 1]),
      Math.abs(a.data[i + 2] - b.data[i + 2]),
    )
    if (delta) changed++
    if (delta >= 8) strong++
    if (heat) {
      // Black = identical. Increase gain to reveal thin contour shifts.
      heat.data[i] = Math.min(255, delta * 8)
      heat.data[i + 1] = Math.min(255, delta * 5)
      heat.data[i + 2] = Math.min(255, delta * 2)
      heat.data[i + 3] = 255
    }
  }
  return { changed, strong }
}

export async function report(work) {
  const data = await Promise.all(
    models.map(async (id) => JSON.parse(await readFile(join(work, id + '.json'), 'utf8'))),
  )
  const images = {}
  async function add(id, path) {
    const bytes = await readFile(path)
    images[id] = 'data:image/png;base64,' + bytes.toString('base64')
    return PNG.sync.read(bytes)
  }
  const rows = []
  for (let i = 0; i < 13; i++) {
    const pair = data.map((d) => d.rows[i])
    const { name, width, height } = pair[0]
    assert.equal(name, pair[1].name)
    const source = await add(name, join(work, name.slice(0, -4) + '.png'))
    const sides = pair.map(({ engine, controls, bodies, count }) => ({
      engine,
      controls,
      count,
      points: points(bodies),
      edits: {},
    }))
    const dist = distances(sides[0].points, sides[1].points, width, height)
    const shared = {}
    for (const key of ['组合', ...Object.keys(actions)]) {
      const frames = await Promise.all(
        pair.map(async ({ outputs }, j) => {
          if (!outputs[key]) return
          const id = models[j] + '/' + outputs[key]
          const img = await add(id, join(work, models[j] + '-png', outputs[key]))
          sides[j].edits[key] = { id, ...difference(source, img) }
          return img
        }),
      )
      if (!frames.every(Boolean)) continue
      if (key === '组合' && Object.keys(actions).some((k) => !!pair[0].outputs[k] !== !!pair[1].outputs[k]))
        continue
      const heat = new PNG({ width, height })
      const id = name + '-' + key
      shared[key] = { id, ...difference(...frames, heat) }
      images[id] = 'data:image/png;base64,' + PNG.sync.write(heat).toString('base64')
    }
    rows.push({ name, caption: captions[i], width, height, sides, dist, shared })
  }
  for (const key of Object.keys(actions)) {
    assert.ok(
      rows.some((row) => row.shared[key]),
      '没有可横向比较的成片 · ' + key,
    )
  }
  const info = data.map(({ rows, ...metadata }) => ({
    ...metadata,
    detected: rows.filter((row) => row.count > 0).length,
    usable: rows.filter((row) => row.controls.length).length,
    exports: rows.reduce((n, row) => n + new Set(Object.values(row.outputs)).size, 0),
  }))
  const result = { info, names, actions, rows }
  const file = join(work, 'compare.html')
  await writeFile(join(work, 'report.json'), JSON.stringify(result, null, 2))
  await writeFile(file, html({ ...result, images }))
  console.log(file)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await run()
function html(data) {
  return `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>ImageStride · 姿态模型对比</title>
<style>
*{box-sizing:border-box}body{margin:0 auto;padding:23px;max-width:1260px;background:#101113;color:#e9e9eb;font:14px/1.55 "Segoe UI","Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}
header,section,nav,.bar,article>div{display:flex;align-items:center;flex-wrap:wrap;gap:8px}header,section,article>div{justify-content:space-between}
h1,h2,h3,p{margin:0}h1{font-size:21px;letter-spacing:.3px}h2{font-size:16px}h3{font-size:15px}b{color:#ffbd66}
header>span,small,footer,p,article>div span{color:#adb1bb;font-size:13px}small{display:block}
button{font:inherit;background:#292b31;color:#d9dbe0;border:1px solid transparent;cursor:pointer;padding:5px 12px;border-radius:6px}
button:hover{background:#363942}button[aria-pressed=true]{border-color:#ffbd66;color:#ffcb80;background:#3a2f22}button:disabled{opacity:.4;cursor:default}
#photos{display:grid;grid-template-columns:repeat(13,minmax(0,1fr));gap:6px;margin:18px 0}
#photos button{overflow:hidden;position:relative;padding:2px;font-size:12px}
#photos img,figure img{width:100%;display:block}#photos img{aspect-ratio:1.5;object-fit:cover;border-radius:3px}
#photos button[aria-pressed=true] img{opacity:1}#photos button:not(:hover):not([aria-pressed=true]) img{opacity:.6}
section{margin:12px 0}main{display:grid;grid-template-columns:1fr 1fr;gap:14px}
article{background:#1b1d21;border-radius:10px;border:1px solid #292c31;overflow:hidden}
article>div{padding:10px 15px}figure{margin:0;position:relative;overflow:hidden;cursor:zoom-in}
figure>div{position:relative}svg{width:100%;height:100%;position:absolute;inset:0;filter:drop-shadow(0 0 2px #0009)}
figure.zoom>div{transform:scale(2.5)}figure.zoom{cursor:zoom-out}
article p{padding:0 15px 11px;line-height:1.7}article strong{display:block;margin:11px 15px 5px;font-weight:500}
aside{background:#1b1d21;border-radius:8px;padding:12px 16px;margin-top:12px}
details{margin:8px 0;color:#acb3c0}summary{cursor:pointer}footer{margin-top:12px;line-height:1.8}
@media(max-width:900px){#photos{grid-template-columns:repeat(7,minmax(0,1fr))}body{padding:14px}}
@media(max-width:620px){main{grid-template-columns:1fr}button{padding:4px 8px}}
</style>
<header><h1><b>ImageStride</b>　姿态模型对比</h1><span id="source"></span></header>
<nav id="photos" aria-label="内置样片"></nav>
<section><h2 id="title"></h2><nav id="views" aria-label="显示方式"></nav></section>
<section><nav id="actions" aria-label="塑形项目"></nav><small>← → 切换照片　按住空格看原片　点击画面同步放大</small></section>
<main></main>
<aside aria-live="polite"><div id="result"></div><details><summary id="joints"></summary><p id="dist"></p></details></aside>
<footer><p id="summary"></p>
<p>关键点只显示可见度 ≥ 0.60 且在画幅内的鼻尖与双侧肩、肘、腕、髋、膝、踝，左右按人物自身标注。控件名按面板显示，彩色文字提示另一模型没有同名控件。</p>
<p>每个单项从原图单独导出。组合使用各自可用的全部测试项。两组采用相同项目时才计算差异图，黑色表示相同，亮色表示差别较大。</p>
<p>样片没有人工标注的标准答案。点位和像素差异均不代表准确度。</p>
</footer>
<script type="application/json" id="dataset">${JSON.stringify(data).replaceAll('<', '\\u003c')}</script>
<script>(${show.toString()})()</script>
</html>`
}

function show() {
  const $ = (query) => document.querySelector(query)
  const { rows, info, actions, images, names } = JSON.parse($('#dataset').textContent)
  const tags = ['Lite', 'Heavy'],
    colors = ['#63e6e2', '#ffba62']
  const stages = ['关键点', '塑形效果', '差异图', '原片']
  let index = 0,
    mode = '关键点',
    action = '组合',
    peek = false,
    zoom = false
  function button(parent, title, click) {
    const el = document.createElement('button')
    el.textContent = title
    el.onclick = () => {
      click()
      draw()
    }
    $(parent).append(el)
    return el
  }
  const photos = rows.map((row, i) => {
    const el = button('#photos', row.name.slice(4, 8), () => {
      index = i
    })
    el.title = row.caption + ' · ' + row.name
    const image = new Image()
    image.alt = row.caption
    image.src = images[row.name]
    el.prepend(image)
    return el
  })
  const views = stages.map((label) =>
    button('#views', label, () => {
      mode = label
    }),
  )
  const keys = ['组合', ...Object.keys(actions)]
  const edits = keys.map((label) =>
    button('#actions', label === '组合' ? '组合' : label + ' +' + actions[label], () => {
      action = label
      if (mode !== '差异图') mode = '塑形效果'
    }),
  )
  const cards = tags.map((label, j) => {
    const card = document.createElement('article')
    card.innerHTML =
      '<div><h3></h3><span></span></div><figure><div><img alt=""><svg></svg></div></figure><strong></strong><p></p>'
    card.querySelector('h3').style.color = colors[j]
    $('main').append(card)
    const box = card.querySelector('figure')
    function focus(event) {
      const bounds = box.getBoundingClientRect()
      for (const node of document.querySelectorAll('figure>div'))
        node.style.transformOrigin = `${((event.clientX - bounds.x) * 100) / bounds.width}% ${((event.clientY - bounds.y) * 100) / bounds.height}%`
    }
    box.onpointermove = (event) => {
      if (zoom) focus(event)
    }
    box.onclick = (event) => {
      zoom = !zoom
      focus(event)
      document.querySelectorAll('figure').forEach((node) => node.classList.toggle('zoom', zoom))
    }
    return (selector) => card.querySelector(selector)
  })
  function skeleton(points, color, ratio) {
    return points
      .map((body) => {
        const coords = (id) => [body[id].x * 1000, body[id].y * ratio]
        let svg = ''
        for (const [a, b] of [
          [11, 12],
          [11, 13],
          [13, 15],
          [12, 14],
          [14, 16],
          [11, 23],
          [12, 24],
          [23, 24],
          [23, 25],
          [25, 27],
          [24, 26],
          [26, 28],
        ]) {
          if (body[a] && body[b])
            svg += `<path d="M${coords(a)} L${coords(b)}" stroke="${color}" stroke-width="3.2"/>`
        }
        for (const [id, p] of Object.entries(body)) {
          const [x, y] = coords(id)
          svg += `<circle cx="${x}" cy="${y}" r="6.5" fill="${color}" stroke="#101215" stroke-width="2"><title>${names[id]} · ${(p.visibility * 100).toFixed(0)}%</title></circle>`
        }
        return svg
      })
      .join('')
  }
  $('#source').textContent = `v${info[0].version}　/　${rows.length} 张内置样片　/　离线实测`
  $('#summary').textContent = info
    .map(
      (d, j) =>
        `${tags[j]} ${(d.bytes / 1048576).toFixed(1)} MiB，${d.detected} 张检出姿态，${d.usable} 张可调身形，${d.exports} 张 PNG 通过预览一致性检查。`,
    )
    .join('　')
  function draw() {
    const { name, caption, sides, width, height, dist, shared } = rows[index]
    const available = (key) => sides.some((side) => side.edits[key])
    if (!available(action)) action = '组合'
    const view = peek ? '原片' : mode
    const diff = shared[action]
    const stat = (n) => `${n.toLocaleString('zh-CN')} 像素（${((n * 100) / (width * height)).toFixed(2)}%）`
    const pressed = (buttons, active) =>
      buttons.forEach((el, i) => el.setAttribute('aria-pressed', String(i === active)))
    pressed(photos, index)
    pressed(views, stages.indexOf(view))
    pressed(edits, available(action) ? keys.indexOf(action) : -1)
    edits.forEach((el, i) => {
      const key = keys[i]
      const only = tags.filter((tag, j) => sides[j].edits[key])
      el.disabled = !only.length
      el.title = !only.length
        ? '此图没有可用成片'
        : only.length === 1
          ? '仅 ' + only[0] + ' 可用'
          : '两组均可用'
    })
    $('#title').textContent = `${name}　${caption}　${width} × ${height}`
    for (const [j, find] of cards.entries()) {
      const { count, controls, points, engine, edits } = sides[j]
      const output = edits[action]
      const total = points.reduce((n, b) => n + Object.keys(b).length, 0)
      const overlay = view === '差异图' && j === 0
      const heat = view === '差异图' && j === 1
      const active = view === '塑形效果' ? output?.id : heat ? diff?.id : null
      const id = active || name
      const img = find('img')
      if (img.dataset.id !== id) {
        img.dataset.id = id
        img.src = images[id]
      }
      const heading = overlay
        ? '关键点叠加 · 青色 Lite / 琥珀色 Heavy'
        : heat
          ? '输出差异'
          : `${tags[j]}　${engine === 'GPU' ? 'GPU 优先' : engine}`
      img.alt = heading + ' · ' + caption
      find('h3').textContent = heading
      find('span').textContent =
        view === '差异图'
          ? heat
            ? diff
              ? '最大通道差 × 8'
              : '无可比成片'
            : name
          : `${count} 个姿态　${total} 个关键点　${controls.length} 个控件`
      const svg = find('svg')
      const ratio = (1000 * height) / width
      svg.setAttribute('viewBox', `0 0 1000 ${ratio}`)
      svg.innerHTML = overlay
        ? sides.map((side, k) => skeleton(side.points, colors[k], ratio)).join('')
        : view === '关键点'
          ? skeleton(points, colors[j], ratio)
          : ''
      const selected =
        action === '组合'
          ? Object.keys(actions)
              .filter((k) => edits[k])
              .join(' + ')
          : action
      const effect = output ? `${selected}　改变 ${stat(output.changed)}` : `未开放${action}，保留原片`
      find('strong').textContent =
        view === '原片'
          ? '未经调整的原片'
          : overlay
            ? '同图关键点位置'
            : heat
              ? diff
                ? '金色越亮表示差异越大'
                : '无相同条件的成片，显示原片'
              : view === '关键点'
                ? `${tags[j]} · ${count ? '画幅内可见关键点' : '未检出有效姿态'}`
                : effect
      const list = find('p')
      list.textContent = tags[j] + ' 可用项目　'
      if (!controls.length) list.append(count ? '通过姿态检测，未通过部位几何检查' : '无')
      controls.forEach((label, i) => {
        const item = document.createElement('span')
        if (i) list.append('、')
        item.textContent = label
        if (!sides[1 - j].controls.includes(label)) {
          item.style.color = colors[j]
          item.title = '另一模型未显示同名控件'
        }
        list.append(item)
      })
    }
    const difference = diff
      ? `${action}两张成片相差 ${stat(diff.changed)}，其中最大通道差 ≥ 8 的有 ${stat(diff.strong)}。`
      : shared['一键瘦身']
        ? '两组可用的项目不同，暂不统计像素差异。选择「一键瘦身」可看同条件成片。'
        : '两组没有同条件的这一项成片，暂不统计像素差异。'
    $('#result').textContent = difference
    $('details').open = false
    $('#joints').textContent = dist.length
      ? `${dist.length} 个共同可见点，最大位移为${dist[0].name} ${dist[0].px.toFixed(2)} px`
      : '没有可配对的单人关键点'
    $('#dist').textContent = dist.map((p) => `${p.name} ${p.px.toFixed(2)} px`).join('　')
  }
  document.addEventListener('keydown', (event) => {
    if (event.code === 'Space') {
      event.preventDefault()
      if (!peek) {
        peek = true
        draw()
      }
    }
    if (['ArrowRight', 'ArrowLeft'].includes(event.key)) {
      index = (index + (event.key === 'ArrowRight' ? 1 : -1) + rows.length) % rows.length
      draw()
    }
  })
  const release = () => {
    if (peek) {
      peek = false
      draw()
    }
  }
  document.addEventListener('keyup', (e) => {
    if (e.code === 'Space') release()
  })
  window.addEventListener('blur', release)
  draw()
}
