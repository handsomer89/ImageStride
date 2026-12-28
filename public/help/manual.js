'use strict'

// Keep chapter scripts local and synchronous under file://. Only trusted, packaged
// chapter HTML is parsed. Queries, camera names and search excerpts are plain text.
const byId = (id) => document.getElementById(id)
const version = byId('help-version').textContent
const product = version ? 'ImageStride ' + version : 'ImageStride'
const edition = version ? 'Windows x64　·　' + version : 'Windows x64'
function showProduct(root) {
  root.querySelectorAll('[data-product]').forEach(node => { node.textContent = product })
}
showProduct(document)
function element(tag, text) {
  const node = document.createElement(tag)
  if (text !== undefined) node.textContent = text
  return node
}
function link(id, text) {
  const node = element('a', text)
  node.href = '#' + id
  return node
}
function heading(node) {
  return node.textContent.trim()
}

const groups = new Map()
const catalog = window.ImageStrideCameras
const chapters = window.ImageStrideHelp.map(({ id, title, group, html }, index) => {
  if (!groups.has(group)) {
    const section = element('details')
    const summary = element('summary', group)
    summary.prepend(element('span', String(groups.size + 1).padStart(2, '0')))
    section.append(summary)
    section.open = groups.size < 2
    byId('groups').append(section)
    groups.set(group, section)
  }
  const item = link(id, title)
  groups.get(group).append(item)
  const article = element('article')
  article.id = id
  article.hidden = true
  article.setAttribute('aria-labelledby', id + '-title')
  const header = element('header', group + '　/　' + String(index + 1).padStart(2, '0'))
  header.append(element('span', edition))
  const name = element('h2', title)
  name.id = id + '-title'
  name.tabIndex = -1
  const body = element('div')
  body.innerHTML = html
  showProduct(body)
  if (id === 'raw' && catalog) body.querySelector('#formats').textContent = catalog.extensions.join('、').toUpperCase()
  body.querySelectorAll('table').forEach((table) => {
    const wrap = element('div')
    wrap.className = 'table-wrap'
    table.replaceWith(wrap)
    wrap.append(table)
  })
  const parts = Array.from(body.querySelectorAll('h3'))
  parts.forEach((section, n) => {
    section.id ||= id + '-' + (n + 1)
    section.tabIndex = -1
  })
  article.append(header, name, body)
  byId('chapters').append(article)
  const text = Array.from(body.querySelectorAll('p, li, h3, h4, th, td, dt, dd, aside, figcaption'), heading)
    .join(' ').replace(/\s+/g, ' ')
  const key = (title + ' ' + text).toLowerCase()
  const labels = parts.map(heading).join(' ').toLowerCase()
  return { id, title, index, item, article, parts, name, text, key, labels }
})

const phone = matchMedia('(max-width: 820px)')
const menu = byId('menu')
const contents = byId('contents')
function revealItem() {
  if (!contents.clientHeight) return
  const rect = current.item.getBoundingClientRect()
  if (rect.bottom > innerHeight || rect.top < contents.getBoundingClientRect().top)
    contents.scrollTop += rect.top - innerHeight / 2
}
function drawer(open) {
  contents.classList.toggle('open', open)
  byId('shade').hidden = !open
  menu.setAttribute('aria-expanded', String(open))
  menu.setAttribute('aria-label', open ? '关闭目录' : '打开目录')
  byId('reader').inert = open
  if (open) revealItem()
}
menu.onclick = () => drawer(!contents.classList.contains('open'))
byId('shade').onclick = () => drawer(false)
phone.addEventListener('change', () => drawer(false))
const theme = byId('theme')
function setTheme(dark) {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  theme.title = dark ? '切换到浅色' : '切换到深色'
  theme.setAttribute('aria-label', theme.title)
}
setTheme(matchMedia('(prefers-color-scheme: dark)').matches)
theme.onclick = () => setTheme(document.documentElement.dataset.theme !== 'dark')
byId('print').onclick = () => window.print()
byId('zoom').onclick = () => byId('zoom').close()
byId('enlarge').onclick = () => byId('zoom').showModal()

// Use the table from the bundled WASM fallback. Preserve its aliases and caveats in
// the results, including qualifiers that may distinguish two compression modes.
const camera = byId('camera')
const models = byId('model-list')
const aliases = {
  佳能: 'canon', 尼康: 'nikon', 索尼: 'sony', 富士: 'fuji', 松下: 'panasonic',
  奥林巴斯: 'olympus', 莱卡: 'leica', 徕卡: 'leica', 柯达: 'kodak', 宾得: 'pentax',
  哈苏: 'hasselblad', 苹果: 'apple', 适马: 'sigma', 三星: 'samsung', 理光: 'ricoh',
}
function folded(text) {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
}
const cameraBrand = new RegExp(Object.keys(aliases).join('|'), 'g')
const cameraIndex = (catalog?.models || []).map((label) => ({ label, key: folded(label) }))
function findCameras(value) {
  const terms = value.toLowerCase().replace(cameraBrand, (word) => aliases[word] + ' ')
    .split(/\s+/).map(folded).filter(Boolean)
  if (!terms.length && value.trim()) return []
  return cameraIndex.filter(({key}) => terms.every((word) => key.includes(word)))
}
function showCameras() {
  const entries = findCameras(camera.value)
  byId('camera-count').textContent = !catalog ? '缺少机型清单，请检查 help 文件夹。'
    : entries.length ? '匹配 ' + entries.length + ' / ' + cameraIndex.length + ' 个条目 · WASM LibRaw ' + catalog.version
    : '未找到条目。请尝试英文品牌、机身型号或较短的型号片段，再用实际文件试导。'
  models.replaceChildren(...entries.map(({label}) => element('li', label)))
  models.scrollTop = 0
}
camera.oninput = showCameras

let current
let headings = []
const outline = byId('outline')
function trackPosition() {
  byId('top').hidden = scrollY < 350
  const line = document.querySelector('.mast').offsetHeight + 52
  const reachedEnd = scrollY > 0 && innerHeight + scrollY >= document.documentElement.scrollHeight - 2
  const selected = reachedEnd ? headings.at(-1) : headings.findLast(({node}) => node.getBoundingClientRect().top <= line)
  for (const row of headings) {
    if (row === selected) row.anchor.setAttribute('aria-current', 'location')
    else row.anchor.removeAttribute('aria-current')
  }
}
function turn(chapter, prev) {
  const node = link(chapter.id, prev ? '← 上一章' : '下一章 →')
  node.toggleAttribute('data-prev', prev)
  node.append(element('b', chapter.title))
  byId('turn').append(node)
}
function display(chapter) {
  if (current) {
    current.article.hidden = true
    current.item.removeAttribute('aria-current')
  }
  current = chapter
  current.article.hidden = false
  current.item.parentNode.open = true
  current.item.setAttribute('aria-current', 'page')
  if (current.id === 'raw' && !models.childNodes.length) showCameras()
  document.title = current.title + ' · ' + product + ' 帮助中心'
  outline.replaceChildren()
  if (current.parts.length) outline.append(element('h2', '本章内容'))
  headings = current.parts.map((node) => {
    const anchor = link(node.id, heading(node))
    outline.append(anchor)
    return { node, anchor }
  })
  byId('rail').scrollTop = 0
  byId('turn').replaceChildren()
  if (current.index) turn(chapters[current.index - 1], true)
  if (current.index + 1 < chapters.length) turn(chapters[current.index + 1], false)
  revealItem()
}
window.addEventListener('scroll', trackPosition, { passive: true })
window.addEventListener('resize', trackPosition)
window.addEventListener('resize', revealItem)
// Replace an in-flight End-key animation. An immediate jump alone can
// leave the remaining keyboard scroll delta below the chapter heading.
byId('top').onclick = () => {
  const motion = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
  visit(current.id, [], motion)
}


// Highlight only text nodes. Replacing innerHTML here would lose focus, event
// listeners and the camera catalogue's current query when following a result.
function unmark() {
  current?.article.querySelectorAll('mark').forEach((mark) => {
    const parent = mark.parentElement
    mark.replaceWith(mark.textContent)
    parent.normalize()
  })
}
function matchWord(word) {
  // Ctrl+S and Ctrl+Shift+S lead to different actions.
  const exact = /^(ctrl|shift|alt)\+/.test(word) ? '(?![a-z0-9+])' : ''
  return word.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&') + exact
}
function marks(root, tokens) {
  const pattern = tokens.map(matchWord).join('|')
  const matcher = new RegExp(pattern, 'gi')
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes = []
  while (walker.nextNode()) {
    const text = walker.currentNode
    if (!text.parentElement.closest('header, .camera')) nodes.push(text)
  }
  for (const text of nodes) {
    const parts = []
    let start = 0
    for (const hit of text.data.matchAll(matcher)) {
      parts.push(text.data.slice(start, hit.index), element('mark', hit[0]))
      start = hit.index + hit[0].length
    }
    if (parts.length) text.replaceWith(...parts, text.data.slice(start))
  }
}

const query = byId('query')
const matches = byId('matches')
let hits = []
let selectedIndex = -1
function hideResults() {
  byId('results').hidden = true
  query.setAttribute('aria-expanded', 'false')
  query.removeAttribute('aria-activedescendant')
  selectedIndex = -1
}
function selectResult(index) {
  if (!hits.length) return
  matches.children[selectedIndex]?.setAttribute('aria-selected', 'false')
  selectedIndex = (index + hits.length) % hits.length
  const node = matches.children[selectedIndex]
  node.setAttribute('aria-selected', 'true')
  query.setAttribute('aria-activedescendant', node.id)
  node.scrollIntoView({ block: 'nearest' })
}
function terms() {
  // Accept paths copied from Settings and compact forms such as 16GiB
  // or GPU加速. Keep shortcut and camera query handling independent.
  const clean = query.value.trim().toLowerCase().replace(/\s*\+\s*/g, '+')
    .replace(/→/g, ' ')
    .replace(/(\d)([kmgt]i?b)\b/g, '$1 $2')
    .replace(/gpu加速/g, 'gpu 加速')
    .replace(/sha256/g, 'sha-256')
  return [...new Set(clean.split(/\s+/).filter(Boolean))].sort((a, b) => b.length - a.length)
}
function search() {
  const words = terms()
  if (!words.length) {
    unmark()
    return hideResults()
  }
  hits = []
  const patterns = words.map((word) => new RegExp(matchWord(word)))
  const path = query.value.includes('→') && query.value.toLowerCase().replace(/\s+/g, '')
  for (const { id, title, text, key, labels } of chapters) {
    if (!patterns.every((pattern) => pattern.test(key))) continue
    const lower = text.toLowerCase()
    const at = patterns.map((pattern) => lower.search(pattern)).find((pos) => pos >= 0) ?? 0
    const start = Math.max(0, at - 18)
    const excerpt = (start ? '…' : '') + text.slice(start, start + 82) + (text.length > start + 82 ? '…' : '')
    let weight = id === 'shortcuts' && words.some((word) => word.includes('+')) ? 20 : 0
    if (path && key.replace(/\s+/g, '').includes(path)) weight += 80
    for (const word of words) {
      if (title.toLowerCase().includes(word)) weight += 20
      if (labels.includes(word)) weight += 8
      weight += Math.min(6, key.split(word).length - 1)
    }
    hits.push({ id, title, excerpt, weight })
  }
  hits.sort((a, b) => b.weight - a.weight)
  const cameras = findCameras(query.value)
  const modelLike = /[a-z\u4e00-\u9fff]/i.test(query.value) && /\d/.test(query.value)
  if (cameras.length && (!hits.length || modelLike || query.value.match(cameraBrand)))
    hits.unshift({
      id: 'raw-cameras',
      title: 'RAW 机型检索 · ' + cameras.length + ' 个条目',
      excerpt: cameras.slice(0, 3).map(({label}) => label).join('、'),
    })
  matches.replaceChildren(...hits.map(({title, excerpt}, i) => {
    const node = element('div')
    node.id = 'hit-' + i
    node.setAttribute('role', 'option')
    node.append(element('strong', title), element('small', excerpt))
    marks(node, words)
    node.onclick = () => openResult(i)
    return node
  }))
  byId('count').textContent = hits.length ? hits.length + ' 条结果　↑ ↓ 选择，回车打开'
    : '未找到匹配内容。试试较短的功能名，例如“降噪”或“导出”。'
  byId('results').hidden = false
  query.setAttribute('aria-expanded', 'true')
  query.removeAttribute('aria-activedescendant')
  selectedIndex = -1
  selectResult(0)
}
function openResult(index) {
  const hit = hits[index]
  if (!hit) return
  if (hit.id === 'raw-cameras') {
    camera.value = query.value.trim()
    showCameras()
  }
  visit(hit.id, hit.id === 'raw-cameras' ? [] : terms())
}
function visit(id, words = [], behavior = 'instant') {
  if (location.hash !== '#' + id) history.pushState(null, '', '#' + id)
  navigate(id, words, behavior)
}
function navigate(id, words = [], behavior = 'instant') {
  const target = byId(id)
  const chapter = chapters.find((entry) => entry.article.contains(target)) || chapters[0]
  hideResults()
  drawer(false)
  unmark()
  if (chapter !== current) display(chapter)
  if (words.length) marks(current.article, words)
  const section = current.parts.includes(target) ? target : current.name
  section.focus({ preventScroll: true })
  const hit = current.article.querySelector('mark')
  if (hit && !current.name.contains(hit)) hit.scrollIntoView({ block: 'center' })
  else if (section === current.name) window.scrollTo({ top: 0, left: 0, behavior })
  else section.scrollIntoView()
  trackPosition()
}
query.addEventListener('input', search)
query.addEventListener('focus', () => {
  drawer(false)
  search()
})
query.addEventListener('click', () => { if (byId('results').hidden) search() })
query.addEventListener('keydown', (event) => {
  if (event.isComposing) return
  if (event.key === 'Escape') {
    event.preventDefault()
    query.value = ''
    unmark()
    hideResults()
    query.blur()
  } else if (!byId('results').hidden && hits.length) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      selectResult(selectedIndex + (event.key === 'ArrowDown' ? 1 : -1))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      openResult(selectedIndex)
    }
  }
})
document.addEventListener('keydown', (event) => {
  if (event.isComposing || byId('zoom').open || event.defaultPrevented) return
  if (event.key === 'Escape' && contents.classList.contains('open')) {
    drawer(false)
    menu.focus()
  } else if (event.key === 'Escape' && query.value && event.target !== camera) {
    query.value = ''
    unmark()
    hideResults()
  }
  if ((event.key === '/' && !event.target.closest('input')) || (event.ctrlKey && event.key.toLowerCase() === 'k')) {
    event.preventDefault()
    query.focus()
    query.select()
  }
})
document.addEventListener('click', (event) => {
  if (!event.target.closest('.search')) hideResults()
  const anchor = event.target.closest('a[href^="#"]')
  if (!anchor || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  if (anchor.hash === '#reader') {
    byId('reader').focus()
    return
  }
  visit(anchor.hash.slice(1))
})
document.addEventListener('focusin', (event) => {
  if (!event.target.closest('.search')) hideResults()
})
window.addEventListener('hashchange', () => navigate(location.hash.slice(1)))
navigate(location.hash.slice(1))
