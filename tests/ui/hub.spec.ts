import { expect, test } from '@playwright/test'
import { build } from 'vite'

// Use the real dialog, catalog and file codecs. Replace the desktop bridge, with
// explicit barriers for late completions. No GitHub or OS clipboard access.
declare global {
  interface Window {
    hubProbe: {
      fail: boolean
      calls: string[]
      copied: string
      imports: string[]
      release: () => void
      reads: string[]
      statsCalls: string[]
      updates: string[]
      active: Record<string, string>
      statsError?: 'list' | 'vote' | 'fallback'
      hold?: 'download' | 'like' | 'catalog' | 'list' | 'sources' | 'page' | 'search' | 'preview' | 'rank'
      resume: () => void
      rejectSave?: boolean
      officialOnly?: boolean
      paged?: boolean
      legacy?: boolean
      failPart?: 'page' | 'search' | 'rank'
      parts: string[]
      batches: (string[] | null)[]
      community?: boolean
      rankings: { order: string; after?: string; include?: string }[]
    }
  }
}
const transport = `
  const probe = window.hubProbe = {
    calls: [], fail: false, imports: [], reads: [], updates: [], statsCalls: [], parts: [], batches: [], rankings: [],
    active: {preset:'cloudflare', workflow:'cloudflare', model:'official'},
  }
  const custom = '0123456789abcdef'
  const sources = [
    {id:'official', name:'GitHub 官方源', url:'https://official.invalid/', official:true},
    {id:'cloudflare', name:'Cloudflare 官方源', url:'https://cloudflare.invalid/', official:true},
    {id:custom, name:'摄影小组', url:'https://group.invalid/', stats:'https://group.invalid/stats'},
  ]
  const book = new Map()
  const downloaded = new Set()
  const row = (downloads,likes,ratingSum,ratingCount,myRating=0,liked=false) =>
    ({downloads,likes,ratingSum,ratingCount,myRating,liked})
  const waitFor = async action => {
    if (probe.hold !== action) return
    probe.hold = undefined
    await new Promise(resolve => {probe.resume = resolve})
  }
  document.execCommand = (action) => {
    if (action !== 'copy') return false
    const el = document.activeElement
    probe.copied = el.value.slice(el.selectionStart, el.selectionEnd)
    return true
  }
  const base = {kind:'preset', id:'natural-skin', version:1, title:'原版肤色', category:'人像',
    author:'Luna', description:'柔化高光，保留皮肤纹理', tags:['暖调','胶片'],
    previewSha256:'1'.repeat(64), sha256:'2'.repeat(64)}
  const entries = [
    base,
    {...base, version:2, title:'自然肤色'},
    {...base, id:'studio', title:'棚拍柔光', category:'灯光', tags:['暖调','电影胶片']},
    {...base, id:'night', title:'夜景', category:'风光', author:'River',
      description:'<b>暗部</b>', tags:['星空'], previewSha256:undefined},
    {...base, kind:'workflow', id:'studio', title:'工作室换景'},
    {...base, kind:'model', id:'matte', title:'精细抠图', modelId:'matte', previewSha256:undefined},
    {...base, kind:'model', id:'unknown', title:'未收录模型', modelId:'unknown', previewSha256:undefined},
  ]
  const catalogs = new Map()
  function collection(kind) {
    if (catalogs.has(kind)) return catalogs.get(kind)
    const rows = Array.from({ length:3000 }, (_,i) => ({
      ...base, kind, id:'item-' + (i+1), version:2, title:'样例' + (i+1),
      category:i < 24 ? '人像' : i < 2999 ? '风光' : '独立分类',
      tags:i < 2998 ? ['暖调'] : ['远景'],
    }))
    Object.assign(rows[0],{beforeSha256:'a'.repeat(64), afterSha256:'b'.repeat(64)})
    rows[2999].previewSha256 = undefined
    if (kind === 'workflow') rows[2999].id = 'studio'
    rows.push({...rows[2999],version:1,title:'早期版本'})
    catalogs.set(kind,rows)
    return rows
  }
  async function readPart(kind,source,part,digest,rows) {
    const page = parseInt(digest,16)
    const tag = part === 'page' ? part + page : part === 'image' ? part + digest[0] : part
    probe.parts.push(source + '/' + tag)
    await waitFor(part)
    if (probe.failPart === part) throw Error('读取失败')
    const result = data => ({source,cached:false,text:JSON.stringify({version:2,kind,...data})})
    if (part === 'start') return result({
      format:'ImageStrideDirectory', total:3000, count:rows.length, categories:['人像','风光','独立分类'],
      first:rows.slice(0,24), more:Array.from({length:125}, (_,i) => (i+1).toString(16).padStart(64,'0')),
      search:'f'.repeat(64),
    })
    if (part === 'page') return result({format:'ImageStridePage',entries:rows.slice(page*24,page*24+24)})
    if (part === 'search') return result({format:'ImageStrideSearch',entries:rows.map(
      ({id,version,title,category,author,tags,description}) => [id,version,title,category,author,tags,description],
    )})
    if (part === 'image') return {source,cached:false,text:document.createElement('canvas').toDataURL('image/jpeg')}
    throw Error('无效的分页请求')
  }
  window.imageStride = {
    onModelEvent() {},
    async modelList() { return {catalog:[{id:'matte'}], states:[], initial:[]} },
    async hubSources(change) {
      await waitFor('sources')
      if (change) {
        if (change.kind === 'model') throw Error('模型不可切源')
        probe.active[change.kind] = change.action === 'reset' ? 'cloudflare' : change.id
      }
      const all = probe.officialOnly ? sources.filter(s => s.official) : sources
      return {sources:all.map(s => s.id === 'cloudflare' && probe.community ? {...s,stats:s.url} : s),
        active:{...probe.active}}
    },
    async hubStats(request) {
      const {kind, source, action, id, version, value, keys, order, after, include, catalog} = request
      probe.statsCalls.push([kind,source,action].join('/'))
      if (source === 'official') throw Error('GitHub 不能请求统计')
      const mode = (source === custom || probe.community) && probe.statsError !== 'fallback' ? 'community' : 'local'
      const scope = [source,kind,mode].join('/')
      const key = id + '.' + version
      if (!book.has(scope)) book.set(scope,mode === 'community' ? {
        'natural-skin.2':row(30,6,9,3), 'studio.1':row(100,15,0,0), 'night.1':row(9,15,14,3),
      } : {'natural-skin.1':row(1,1,5,1,5,true)})
      const rows = book.get(scope)
      if (action === 'rank') {
        probe.rankings.push(request)
        await waitFor('rank')
        if (probe.failPart === 'rank') throw Error('排行请求失败')
        if ((source !== 'cloudflare' && source !== custom) || mode !== 'community' || catalog !== 'f'.repeat(64))
          throw Error('排行来源错误')
        const hits = collection(kind).slice(0,3000).filter((_,i) =>
          !include || (parseInt(include[i >> 2],16) & (1 << (i % 4))))
        if (order !== 'likes') hits.reverse()
        const start = after ? Number(after.split('_')[1]) + 1 : 0
        const entries = hits.slice(start,start+24)
        const values = entries.map((e,i) => {
          const key = e.id + '.' + e.version
          rows[key] = row(3000-start-i,3,9,2)
          return [key,structuredClone(rows[key])]
        })
        return {mode,entries,rows:Object.fromEntries(values),
          next:start+24 < hits.length ? (3000-start-23) + '_' + (start+23) : undefined}
      }
      if (action === 'list') {
        probe.batches.push(keys ?? null)
        await waitFor('list')
        if (probe.statsError === 'list') throw Error('统计不可用')
        if (probe.paged) {
          rows['item-2999.2'] = row(99,11,8,2)
          if (keys) return {mode,rows:Object.fromEntries(keys.filter(k=>rows[k]).map(k=>[k,structuredClone(rows[k])]))}
        }
      } else {
        probe.updates.push([kind,source,key,action,value].join('/'))
        await waitFor(action)
        if (probe.statsError === 'vote') throw Error('提交失败')
        const current = rows[key] ??= row(0,0,0,0)
        if (action === 'like') {
          current.likes += Number(value) - Number(current.liked)
          current.liked = value
        }
        if (action === 'rate') {
          current.ratingSum += value - current.myRating
          current.ratingCount += Number(!!value) - Number(!!current.myRating)
          current.myRating = value
        }
        if (action === 'download' && !downloaded.has(scope + '/' + key)) {
          downloaded.add(scope + '/' + key)
          current.downloads++
        }
        if (probe.paged) return {mode,rows:{[key]:structuredClone(current)}}
      }
      return {mode, rows:structuredClone(rows),
        warning:probe.statsError === 'fallback' ? '社区暂不可用，已使用本机统计。' : undefined}
    },
    async hubRead({kind, source, id, version, refresh, preview, digest, part}) {
      probe.reads.push([kind,source,id || 'index'].join('/'))
      const rows = probe.paged || probe.legacy ? collection(kind) : entries.filter(row => row.kind === kind)
        .map(row => source === custom ? {...row,title:'小组' + row.title} : row)
      if (probe.paged && !id) return readPart(kind,source,part,digest,rows)
      if (!id) {
        await waitFor('catalog')
        if (probe.fail) throw Error('网络已断开')
        const text = JSON.stringify({format:'ImageStrideHub', version:1, kind, entries:rows})
        return {text, source, cached:!refresh, warning:refresh ? undefined : '上次同步的目录'}
      }
      const entry = rows.find(row => row.id === id && row.version === version)
      if (!entry || digest !== (preview ? entry.previewSha256 : entry.sha256)) throw Error('无效条目')
      probe.calls.push((preview ? 'preview' : kind) + ':' + id)
      if (preview) {
        await waitFor('preview')
        if (kind === 'preset' && id === 'studio') await new Promise(resolve => { probe.release = resolve })
        const jpeg = document.createElement('canvas').toDataURL('image/jpeg')
        return {text:JSON.stringify({before:jpeg, after:jpeg})}
      }
      if (kind === 'preset' && probe.fail) throw Error('内容校验失败')
      if (kind === 'workflow' && probe.fail) await new Promise(resolve => { probe.release = resolve })
      return {text:probe[kind](entry.title)}
    },
  }
`
const fixture = `
  import { useState, useLayoutEffect, useRef } from 'react'
  import { createRoot } from 'react-dom/client'
  import '/src/app/studio.css'
  import { serializePreset } from '/src/core/presetFiles'
  import { saveWorkflow, defaults } from '/src/engine/generation/workflow'
  import { LocalPresetImport } from '/src/features/editor/PresetFiles'
  import HubDialog from '/src/features/hub/HubDialog'
  window.hubProbe.preset = name => serializePreset({name, values:{exposure:0.3}})
  window.hubProbe.workflow = name => saveWorkflow({...defaults, name})
  function Host() {
    const [kind, show] = useState()
    const outer = useRef(null)
    useLayoutEffect(() => { outer.current.showModal() }, [])
    const add = (...values) => window.hubProbe.imports.push(values.join('|'))
    return <dialog ref={outer} aria-label="外层" onCancel={() => add('cancel')} onKeyDown={() => add('key')}>
      {['preset','workflow','model'].map(k => <button key={k} onClick={() => show(k)}>{k}</button>)}
      {kind && <HubDialog kind={kind} close={() => show(undefined)}
        localImport={kind === 'preset' ? <LocalPresetImport
          add={rows => rows.map(row => row.preset)}
          done={text => { add('local', text); show(undefined) }} /> :
          kind === 'workflow' && <button onClick={() => add('local')}>从文件导入</button>}
        initialCode={kind === 'workflow' ? 'IS2.W.studio.1' : undefined}
        onPreset={(preset,code,folder) => {
          if (window.hubProbe.rejectSave) throw Error('本机保存失败')
          add(preset.name, code, folder, !!preset.preview)
        }}
        onWorkflow={(flow,code,preview) => add(flow.name, code, !!preview)}
        onModel={add} />}
    </dialog>
  }
  createRoot(document.getElementById('app')).render(<Host/>)
`
let js: string, css: string
test.beforeAll(async () => {
  const entry = process.cwd().replaceAll('\\', '/') + '/src/hub-fixture.tsx'
  const result = await build({
    configFile: false,
    logLevel: 'error',
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    esbuild: { jsx: 'automatic' },
    build: {
      write: false,
      target: 'es2022',
      lib: { entry: 'hub-fixture', formats: ['iife'], name: 'hubFixture' },
    },
    plugins: [
      {
        name: 'hub-fixture',
        resolveId(id) {
          if (id.endsWith('hub-fixture')) return entry
        },
        load(id) {
          if (id === entry) return fixture
        },
      },
    ],
  })
  if (!Array.isArray(result)) throw Error('无法构建共享库测试入口')
  const parts = result[0].output
  js = parts.find((p) => p.type === 'chunk')!.code
  css = parts.map((p) => (p.type === 'asset' && p.fileName.endsWith('.css') ? String(p.source) : '')).join('\n')
})
test.beforeEach(async ({ page }) => {
  await page.setContent('<!doctype html><html lang="zh-CN"><body><div id="app"></div></body></html>')
  await page.addStyleTag({ content: css })
  await page.addScriptTag({ content: transport })
  await page.addScriptTag({ content: js })
})

test('共享库 · 普通搜索仅列最新版，指定口令锁定类型、编号和版本', async ({ page }) => {
  await page.getByText('preset').click()
  const search = page.getByLabel('搜索共享库')
  const rows = page.locator('.hub-list button')
  const selected = page.locator('.hub-detail strong')
  const code = page.getByLabel('共享口令')
  await expect(rows).toHaveCount(3)
  await expect(code).toHaveValue('IS2.P.natural-skin.2')
  await expect(page.getByRole('slider', { name: '前后对比' })).toBeVisible()
  expect(await page.evaluate(() => window.hubProbe.calls)).toEqual(['preview:natural-skin'])
  await search.fill('LUNA 暖调 皮肤 自然 人像')
  await expect(rows).toHaveCount(1)
  await search.fill('')
  await page.getByLabel('资源分类').selectOption('风光')
  await expect(selected).toHaveText('夜景')
  await expect(page.locator('.hub-detail p')).toHaveText('<b>暗部</b>')
  await expect(page.locator('.hub-detail b')).toHaveCount(0)
  await search.fill('IS2.W.studio.1')
  await expect(page.getByText(/这是工作流口令/)).toBeVisible()
  await search.fill('IS2.P.natural-skin.3')
  await expect(page.getByText(/没有口令指定的版本/)).toBeVisible()
  await search.fill('IS2.P.natural-skin.01')
  await expect(page.getByText(/口令格式有误/)).toBeVisible()
  await page.getByRole('button', { name: '清除筛选' }).evaluate((button) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', 'is2.p.natural-skin.1')
    button.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
  })
  await expect(selected).toHaveText('原版肤色')
  await page.getByText('复制口令').click()
  expect(await page.evaluate(() => window.hubProbe.copied)).toBe('IS2.P.natural-skin.1')
  expect(await page.evaluate(() => window.hubProbe.imports)).toEqual([])
  await page.evaluate(() => { window.hubProbe.fail = true })
  await page.getByText('下载到本地').click()
  await expect(page.getByText('内容校验失败')).toBeVisible()
  await expect(code).toHaveValue('IS2.P.natural-skin.1')
  await page.evaluate(() => { window.hubProbe.fail = false })
  await page.getByText('下载到本地').click()
  await expect(search).toHaveCount(0)
  expect(await page.evaluate(() => window.hubProbe.imports)).toEqual(['原版肤色|IS2.P.natural-skin.1|人像|true'])
})

test('共享库 · 小窗口、离线刷新、键盘选项、过期预览与嵌套退出', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 490 })
  await page.getByText('preset').click()
  const dialog = page.getByRole('dialog', { name: '导入预设' })
  await expect(dialog.getByText('预设共享库')).toBeVisible()
  await expect(dialog.getByText('本地缓存')).toBeVisible()
  await page.evaluate(() => { window.hubProbe.fail = true })
  const refresh = dialog.getByRole('button', { name: '刷新' })
  await refresh.click()
  await expect(dialog.getByText(/网络已断开/)).toBeVisible()
  await expect(dialog.getByText('下载到本地')).toBeInViewport({ ratio: 1 })
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  await page.evaluate(() => { window.hubProbe.fail = false })
  await refresh.click()
  await expect(dialog.getByText('最新目录')).toBeVisible()
  await dialog.getByLabel('搜索共享库').press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await expect.poll(() => page.evaluate(() => window.hubProbe.calls)).toContain('preview:studio')
  await page.keyboard.press('ArrowDown')
  await expect(dialog.getByText('无预览图')).toBeVisible()
  await page.evaluate(() => window.hubProbe.release())
  await expect(dialog.locator('.hub-detail strong')).toHaveText('夜景')
  await expect(dialog.getByRole('slider')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: '外层' })).toBeVisible()
  expect(await page.evaluate(() => window.hubProbe.imports)).toEqual([])
})

test('共享库 · 组合标签精确筛选、关键词分隔、分类叠加与口令定位', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 490 })
  await page.getByText('preset').click()
  const search = page.getByLabel('搜索共享库')
  const category = page.getByLabel('资源分类')
  const rows = page.locator('.hub-list button')
  const tags = page.getByRole('group', { name: '标签筛选' })
  const tag = (name: string) => tags.getByRole('button', { name, exact: true })
  const resetTags = page.getByRole('button', { name: '清除标签筛选' })
  await tag('暖调').click()
  await expect(tag('暖调')).toHaveAttribute('aria-pressed', 'true')
  await expect(rows).toHaveCount(2)
  await tag('胶片').click()
  // An exact tag does not include the other entry's longer tag 电影胶片.
  await expect(rows).toHaveCount(1)
  await expect(resetTags).toHaveText('2 个标签')
  await tag('胶片').press('Space')
  await expect(tag('胶片')).toHaveAttribute('aria-pressed', 'false')
  await expect(resetTags).toHaveText('暖调')
  await expect(rows).toHaveCount(2)
  await search.fill('LUNA #胶片,人像，柔化、皮肤＃自然')
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('自然肤色')
  await search.clear()
  await category.selectOption('风光')
  await expect(rows).toHaveCount(0)
  await resetTags.click()
  await expect(category).toHaveValue('风光')
  await expect(rows).toContainText('夜景')
  await tag('星空').click()
  await search.fill('IS2.P.natural-skin.1')
  await expect(resetTags).toHaveCount(0)
  await expect(category).toHaveValue('')
  await expect(rows).toContainText('原版肤色')
  await tag('暖调').click()
  await expect(search).toHaveValue('')
  await expect(rows).toHaveCount(2)
  await search.fill('星空')
  await page.getByRole('button', { name: '清除筛选' }).click()
  await expect(resetTags).toHaveCount(0)
  await expect(rows).toHaveCount(3)
  expect(await page.evaluate(() => window.hubProbe.imports)).toEqual([])
})

test('导入预设 · 离线且没有缓存也可读取本地文件并修正错误', async ({ page }) => {
  await page.evaluate(() => { window.hubProbe.fail = true })
  await page.getByText('preset').click()
  const dialog = page.getByRole('dialog', { name: '导入预设' })
  await expect(dialog.getByText('网络已断开')).toBeVisible()
  await expect(dialog.getByText(/即可离线导入预设/)).toBeVisible()
  await expect(dialog.getByText('下载到本地')).toHaveCount(0)
  const picker = dialog.getByLabel('选择 XMP 或 ISLOOK 预设')
  const choose = async (value: string) => {
    const opened = page.waitForEvent('filechooser')
    await dialog.getByRole('button', { name: '从文件导入' }).click()
    await (await opened).setFiles({ name: 'local.islook', mimeType: 'application/json', buffer: Buffer.from(value) })
  }
  await expect(picker).toHaveCount(1)
  await choose('{')
  await expect(dialog.locator('.pf-notice')).toContainText('local.islook')
  expect(await page.evaluate(() => window.hubProbe.imports)).toEqual([])
  await choose(JSON.stringify({ format: 'ImageStride', version: 2, preset: { name: '离线', values: { exposure: 0.25 } } }))
  await expect(dialog).toHaveCount(0)
  expect(await page.evaluate(() => window.hubProbe.imports)).toEqual(['local|已导入「离线」'])
})

test('共享库 · 搜索框保留原生粘贴，带口令按 Esc 只关闭当前窗口', async ({ page }) => {
  await page.getByText('workflow', { exact: true }).click()
  const search = page.getByLabel('搜索共享库')
  await expect(search).toBeFocused()
  await expect(search).toHaveValue('IS2.W.studio.1')
  const nativePaste = await search.evaluate((input) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', 'IS2.W.another.1')
    return input.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
  })
  expect(nativePaste).toBe(true)
  await search.press('Escape')
  await expect(page.getByRole('dialog', { name: '导入工作流' })).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: '外层' })).toBeVisible()
  expect(await page.evaluate(() => window.hubProbe.imports)).toEqual([])
})

test('共享库 · 关闭后忽略工作流下载，明确导入后回传预览，模型只打开管理入口', async ({ page }) => {
  const open = page.getByText('workflow', { exact: true })
  await open.click()
  const dialog = page.getByRole('dialog', { name: '导入工作流' })
  await expect(dialog.getByText('工作流共享库')).toBeVisible()
  await expect(dialog.getByRole('button', { name: '从文件导入' })).toBeVisible()
  await expect(page.getByLabel('搜索共享库')).toHaveValue('IS2.W.studio.1')
  await page.evaluate(() => { window.hubProbe.fail = true })
  await dialog.getByText('下载到本地').click()
  await expect.poll(() => page.evaluate(() => window.hubProbe.calls)).toContain('workflow:studio')
  await page.getByLabel('关闭共享库').click()
  await page.evaluate(() => {
    window.hubProbe.fail = false
    window.hubProbe.release()
  })
  await open.click()
  await dialog.getByText('下载到本地').click()
  await page.getByText('model', { exact: true }).click()
  await expect(page.locator('.hub-list button')).toHaveCount(1)
  await expect(page.getByLabel('共享库来源')).toHaveCount(0)
  await expect(page.getByLabel('共享库排序')).toHaveCount(0)
  await expect(page.locator('.hub-feedback')).toHaveCount(0)
  await page.getByText('前往模型管理').click()
  expect(await page.evaluate(() => window.hubProbe.imports)).toEqual(['工作室换景|IS2.W.studio.1|true', 'matte'])
  expect(await page.evaluate(() => window.hubProbe.updates)).toEqual(['workflow/cloudflare/studio.1/download/true'])
})

const groupSource = '0123456789abcdef'
test('共享库 · 两个官方镜像可独立切换，官方口令沿用当前镜像且保留指定版本', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 490 })
  await page.evaluate(() => {
    window.hubProbe.officialOnly = true
  })
  const source = page.getByLabel('共享库来源')
  const search = page.getByLabel('搜索共享库')
  const code = page.getByLabel('共享口令')
  const old = 'IS2.P.natural-skin.1'
  await page.getByText('preset').click()
  await expect(source.locator('option')).toHaveText(['GitHub 官方源', 'Cloudflare 官方源'])
  await expect(source).toHaveValue('cloudflare')
  await search.fill(old)
  await expect(page.locator('.hub-title strong')).toHaveText('原版肤色')
  await expect(code).toHaveValue(old)
  await expect(page.getByText('口令指定')).toHaveCount(0)
  await page.getByRole('button', { name: '复制口令' }).click()
  expect(await page.evaluate(() => window.hubProbe.copied)).toBe(old)
  expect(await page.evaluate(() => window.hubProbe.reads.every((s) => s.startsWith('preset/cloudflare/')))).toBe(true)
  await source.selectOption('official')
  await expect.poll(() => page.evaluate(() => window.hubProbe.reads)).toContain('preset/official/index')
  await expect(search).toHaveValue(old)
  await expect(code).toHaveValue(old)
  await expect(page.getByRole('button', { name: '恢复默认' })).toBeInViewport({ ratio: 1 })
  await page.getByRole('button', { name: '恢复默认' }).click()
  await expect(source).toHaveValue('cloudflare')
  await expect(search).toHaveValue(old)
  await expect(code).toHaveValue(old)
  await expect(page.getByRole('button', { name: '恢复默认' })).toHaveCount(0)
  expect(await page.locator('.hub-source').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  await page.getByRole('button', { name: '下载到本地' }).click()
  expect(await page.evaluate(() => window.hubProbe.updates)).toEqual(['preset/cloudflare/natural-skin.1/download/true'])
  expect(await page.evaluate(() => window.hubProbe.imports)).toEqual(['原版肤色|IS2.P.natural-skin.1|人像|true'])
  await page.getByText('workflow', { exact: true }).click()
  await expect(code).toHaveValue('IS2.W.studio.1')
  await expect(source).toHaveValue('cloudflare')
  await expect(page.getByRole('slider', { name: '前后对比' })).toBeVisible()
  expect(await page.evaluate(() => window.hubProbe.reads.filter((s) => s.startsWith('workflow/')))).toEqual([
    'workflow/cloudflare/index', 'workflow/cloudflare/studio',
  ])
  await source.selectOption('official')
  await expect(source).toHaveValue('official')
  await expect(code).toHaveValue('IS2.W.studio.1')
  expect(await page.evaluate(() => window.hubProbe.active)).toEqual({
    preset: 'cloudflare', workflow: 'official', model: 'official',
  })
})

test('共享库 · 已选 GitHub 时预设和工作流只请求该源的目录、预览和文件', async ({ page }) => {
  await page.evaluate(() => {
    window.hubProbe.active.preset = 'official'
    window.hubProbe.active.workflow = 'official'
    window.hubProbe.hold = 'sources'
  })
  const source = page.getByLabel('共享库来源')
  const code = page.getByLabel('共享口令')
  for (const kind of ['preset', 'workflow']) {
    await page.getByText(kind, { exact: true }).click()
    if (kind === 'preset') {
      await expect.poll(() => page.evaluate(() => typeof window.hubProbe.resume)).toBe('function')
      expect(await page.evaluate(() => window.hubProbe.reads)).toEqual([])
      await page.evaluate(() => window.hubProbe.resume())
      await page.getByLabel('搜索共享库').fill('IS2.P.natural-skin.1')
    }
    await expect(source).toHaveValue('official')
    await expect(code).toHaveValue(kind === 'preset' ? 'IS2.P.natural-skin.1' : 'IS2.W.studio.1')
    await page.getByRole('button', { name: '刷新' }).click()
    await expect(page.getByRole('slider', { name: '前后对比' })).toBeVisible()
    await expect(page.getByLabel('共享库排序')).toHaveCount(0)
    await expect(page.locator('.hub-feedback, .hub-metric, .hub-feedback-note')).toHaveCount(0)
    await page.getByRole('button', { name: '下载到本地' }).click()
    await expect(page.locator('.hub-dialog')).toHaveCount(0)
  }
  const state = await page.evaluate(() => window.hubProbe)
  expect(state.reads.every((id) => id.includes('/official/'))).toBe(true)
  expect(state.imports).toEqual(['原版肤色|IS2.P.natural-skin.1|人像|true', '工作室换景|IS2.W.studio.1|true'])
  expect(state.statsCalls).toEqual([])
})

test('共享库 · 切换 GitHub 清除旧统计，恢复默认后 Cloudflare 和第三方统计各自独立', async ({ page }) => {
  await page.getByText('preset').click()
  const source = page.getByLabel('共享库来源')
  const search = page.getByLabel('搜索共享库')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('点赞').click()
  await button('4 星').click()
  await expect(page.locator('.hub-score')).toHaveText('4.0 分 · 1 次评分')
  await page.getByLabel('共享库排序').selectOption('likes')
  await source.selectOption('official')
  await expect.poll(() => page.evaluate(() => window.hubProbe.reads)).toContain('preset/official/index')
  await expect(page.locator('.hub-feedback, .hub-metric')).toHaveCount(0)
  await expect(page.getByLabel('共享库排序')).toHaveCount(0)
  await button('恢复默认').click()
  await expect(source).toHaveValue('cloudflare')
  await expect(button('取消点赞')).toHaveText('1')
  await expect(button('4 星')).toHaveAttribute('aria-pressed', 'true')
  await button('取消点赞').click()
  await button('2 星').click()
  await search.fill('IS2.P.natural-skin.2.' + groupSource)
  await expect(source).toHaveValue(groupSource)
  await expect(page.locator('.hub-title strong')).toHaveText('小组自然肤色')
  await expect(page.locator('.hub-like')).toHaveText('6')
  await search.clear()
  await expect(source).toHaveValue('cloudflare')
  await expect(page.locator('.hub-score')).toHaveText('2.0 分 · 1 次评分')
  await expect(button('点赞')).toHaveText('0')
  await expect(button('2 星')).toHaveAttribute('aria-pressed', 'true')
  expect(await page.evaluate(() => window.hubProbe.updates)).toEqual([
    'preset/cloudflare/natural-skin.2/like/true',
    'preset/cloudflare/natural-skin.2/rate/4',
    'preset/cloudflare/natural-skin.2/like/false',
    'preset/cloudflare/natural-skin.2/rate/2',
  ])
})

test('共享库 · 切到 GitHub 后不显示迟到的 Cloudflare 排行响应', async ({ page }) => {
  await page.evaluate(() => { window.hubProbe.hold = 'list' })
  await page.getByText('preset').click()
  await expect.poll(() => page.evaluate(() => window.hubProbe.statsCalls)).toEqual(['preset/cloudflare/list'])
  const source = page.getByLabel('共享库来源')
  await source.selectOption('official')
  await expect(source).toHaveValue('official')
  await page.evaluate(() => window.hubProbe.resume())
  await expect(page.getByRole('slider', { name: '前后对比' })).toBeVisible()
  await expect(page.locator('.hub-feedback, .hub-metric, .hub-feedback-note')).toHaveCount(0)
  await expect(page.getByLabel('共享库排序')).toHaveCount(0)
  expect(await page.evaluate(() => window.hubProbe.statsCalls)).toEqual(['preset/cloudflare/list'])
})

test('共享库 · 口令绑定来源，临时定位不改默认，不使用同名条目代替未配置来源', async ({ page }) => {
  await page.getByText('preset').click()
  const source = page.getByLabel('共享库来源')
  const search = page.getByLabel('搜索共享库')
  const code = page.getByLabel('共享口令')
  const title = page.locator('.hub-title strong')
  await expect(source).toHaveValue('cloudflare')
  await source.selectOption(groupSource)
  await expect(title).toHaveText('小组自然肤色')
  await expect(code).toHaveValue('IS2.P.natural-skin.2.' + groupSource)
  await expect(page.getByText('社区统计', { exact: true })).toBeVisible()
  await search.fill('IS2.P.natural-skin.2')
  await expect(source).toHaveValue('official')
  await expect(title).toHaveText('自然肤色')
  await expect(page.getByText('口令指定')).toBeVisible()
  await search.clear()
  await expect(title).toHaveText('小组自然肤色')
  await search.fill('IS2.P.natural-skin.2.aaaaaaaaaaaaaaaa')
  await expect(page.getByText(/未添加此共享库来源/)).toBeVisible()
  await expect(code).toHaveCount(0)
  await expect(page.getByText('下载到本地')).toHaveCount(0)
  expect(await page.evaluate(() => window.hubProbe.reads.some((key) => key.includes('aaaaaaaaaaaaaaaa')))).toBe(false)
  await search.clear()
  await expect(title).toHaveText('小组自然肤色')
  expect(await page.evaluate(() => window.hubProbe.active)).toEqual({
    preset: groupSource, workflow: 'cloudflare', model: 'official',
  })
  await page.getByRole('button', { name: '恢复默认' }).click()
  await expect(title).toHaveText('自然肤色')
  await search.fill('IS2.P.natural-skin.2.' + groupSource)
  await page.getByRole('button', { name: '暖调', exact: true }).click()
  await expect(source).toHaveValue(groupSource)
  await expect(title).toHaveText('小组自然肤色')
  await page.getByLabel('清除标签筛选').click()
  await expect(source).toHaveValue('cloudflare')
  await search.fill('IS2.P.natural-skin.1.' + groupSource)
  await expect(title).toHaveText('小组原版肤色')
  await page.getByRole('button', { name: '下载到本地' }).click()
  const state = await page.evaluate(() => window.hubProbe)
  expect(state.active.preset).toBe('cloudflare')
  expect(state.imports).toEqual(['小组原版肤色|IS2.P.natural-skin.1.' + groupSource + '|人像|true'])
  expect(state.updates).toEqual(['preset/' + groupSource + '/natural-skin.1/download/true'])
  expect(state.reads.at(-1)).toBe('preset/' + groupSource + '/natural-skin')
})

test('共享库 · 社区排行按计数和均分排序，无评分置后，同分保留原顺序', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 490 })
  await page.getByText('preset').click()
  await page.getByLabel('共享库来源').selectOption(groupSource)
  const sort = page.getByLabel('共享库排序')
  const titles = page.locator('.hub-list b')
  const names = ['小组自然肤色', '小组棚拍柔光', '小组夜景']
  await expect(titles).toHaveText(names)
  await sort.selectOption('downloads')
  await expect(titles).toHaveText([names[1], names[0], names[2]])
  await sort.selectOption('likes')
  await expect(titles).toHaveText([names[1], names[2], names[0]])
  await sort.selectOption('rating')
  await expect(titles).toHaveText([names[2], names[0], names[1]])
  await expect(page.locator('.hub-metric')).toHaveText(['4.7', '3.0', '—'])
  await expect(page.locator('.hub-downloads')).toHaveText('9')
  await expect(page.locator('.hub-like')).toHaveText('15')
  await expect(page.locator('.hub-score')).toHaveText('4.7 分 · 3 次评分')
  await sort.selectOption('default')
  await expect(titles).toHaveText(names)
  await expect(page.getByText('下载到本地')).toBeInViewport({ ratio: 1 })
  for (const selector of ['.hub-dialog', '.hub-source', '.hub-tools', '.hub-list-head', '.hub-feedback']) {
    expect(await page.locator(selector).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  }
  expect(await page.evaluate(() => window.hubProbe.updates)).toEqual([])
})

test('共享库 · 本机点赞、评分修改和撤销，提交失败保留原值，社区离线可继续本机操作', async ({ page }) => {
  await page.getByText('preset').click()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const score = page.locator('.hub-score')
  await expect(page.getByText('本机统计', { exact: true })).toBeVisible()
  await expect(score).toHaveText('暂无评分')
  await button('点赞').click()
  await expect(button('取消点赞')).toHaveText('1')
  await button('取消点赞').click()
  await expect(button('点赞')).toHaveText('0')
  await button('3 星').click()
  await expect(score).toHaveText('3.0 分 · 1 次评分')
  await button('5 星').click()
  await expect(score).toHaveText('5.0 分 · 1 次评分')
  await page.evaluate(() => { window.hubProbe.statsError = 'vote' })
  await button('2 星').click()
  await expect(page.getByText(/操作未保存/)).toBeVisible()
  await expect(button('5 星')).toHaveAttribute('aria-pressed', 'true')
  await expect(score).toHaveText('5.0 分 · 1 次评分')
  await page.evaluate(() => { window.hubProbe.statsError = undefined })
  await button('撤销评分').click()
  await expect(score).toHaveText('暂无评分')
  await page.evaluate(() => { window.hubProbe.statsError = 'fallback' })
  await page.getByLabel('共享库来源').selectOption(groupSource)
  await expect(page.getByText(/社区暂不可用/)).toBeVisible()
  await expect(page.getByText('本机统计', { exact: true })).toBeVisible()
  await button('点赞').click()
  await expect(button('取消点赞')).toHaveText('1')
  expect(await page.evaluate(() => window.hubProbe.updates)).toEqual([
    'preset/cloudflare/natural-skin.2/like/true',
    'preset/cloudflare/natural-skin.2/like/false',
    'preset/cloudflare/natural-skin.2/rate/3',
    'preset/cloudflare/natural-skin.2/rate/5',
    'preset/cloudflare/natural-skin.2/rate/2',
    'preset/cloudflare/natural-skin.2/rate/0',
    'preset/' + groupSource + '/natural-skin.2/like/true',
  ])
})

test('共享库 · 只统计保存成功的下载，统计中断不影响关闭，同版重复下载只计一次', async ({ page }) => {
  const open = page.getByText('preset', { exact: true })
  await page.evaluate(() => {
    window.hubProbe.statsError = 'list'
    window.hubProbe.rejectSave = true
  })
  await open.click()
  const download = page.getByRole('button', { name: '下载到本地' })
  await expect(page.getByText(/统计暂不可用/)).toBeVisible()
  await download.click()
  await expect(page.getByText('本机保存失败')).toBeVisible()
  expect(await page.evaluate(() => window.hubProbe.updates)).toEqual([])
  await page.evaluate(() => {
    window.hubProbe.rejectSave = false
    window.hubProbe.hold = 'download'
  })
  await download.click()
  await expect(page.locator('.hub-dialog')).toHaveCount(0)
  await page.evaluate(() => {
    window.hubProbe.statsError = undefined
    window.hubProbe.resume()
  })
  await open.click()
  await expect(page.locator('.hub-downloads')).toHaveText('1')
  await download.click()
  await open.click()
  await expect(page.locator('.hub-downloads')).toHaveText('1')
  expect(await page.evaluate(() => window.hubProbe.imports.length)).toBe(2)
})

test('共享库 · 切源后忽略迟到的目录与点赞响应', async ({ page }) => {
  await page.evaluate(() => { window.hubProbe.hold = 'catalog' })
  await page.getByText('preset').click()
  await expect.poll(() => page.evaluate(() => window.hubProbe.reads)).toContain('preset/cloudflare/index')
  const source = page.getByLabel('共享库来源')
  await source.selectOption(groupSource)
  await expect(page.locator('.hub-title strong')).toHaveText('小组自然肤色')
  await page.evaluate(() => {
    window.hubProbe.resume()
    window.hubProbe.hold = 'like'
  })
  await expect(page.locator('.hub-like')).toHaveText('6')
  await page.getByRole('button', { name: '点赞' }).click()
  await expect(page.locator('.hub-feedback')).toHaveAttribute('aria-busy', 'true')
  await source.selectOption('official')
  await expect(page.locator('.hub-title strong')).toHaveText('自然肤色')
  await page.evaluate(() => window.hubProbe.resume())
  await expect(page.locator('.hub-feedback, .hub-metric, .hub-feedback-note')).toHaveCount(0)
  await expect(page.getByLabel('共享库排序')).toHaveCount(0)
  expect(await page.evaluate(() => window.hubProbe.statsCalls.some((key) => key.includes('/official/')))).toBe(false)
  await expect(page.getByLabel('共享口令')).toHaveValue('IS2.P.natural-skin.2')
})

const batch = (offset: number) => Array.from({ length: 24 }, (_, i) => 'item-' + (offset + i + 1) + '.2')

test('共享库分页 · 三千项首批、按需滚动重试、键盘翻页与跨镜像定位', async ({ page }) => {
  await page.evaluate(() => {
    window.hubProbe.paged = true
  })
  await page.getByText('preset').click()
  const list = page.locator('.hub-list')
  const bottom = () =>
    list.evaluate((node) => {
      node.scrollTop = node.scrollHeight
    })
  const state = () =>
    page.evaluate(() => {
      const { batches, parts, calls } = window.hubProbe
      return { batches, parts, calls }
    })
  await expect(page.getByText('共 3000 项')).toBeVisible()
  await expect(list.locator('button')).toHaveCount(24)
  await expect(page.getByLabel('资源分类').locator('option')).toHaveText([
    '全部分类',
    '人像',
    '风光',
    '独立分类',
  ])
  await expect(page.locator('.hub-meta')).toHaveText('人像 · Luna')
  await expect(page.locator('.hub-dialog footer small')).toHaveCount(0)
  await expect(page.getByRole('slider')).toBeVisible()
  const initial = ['cloudflare/start', 'cloudflare/imagea', 'cloudflare/imageb']
  expect(await state()).toEqual({ batches: [batch(0)], parts: initial, calls: [] })
  await page.evaluate(() => {
    window.hubProbe.failPart = 'page'
  })
  await bottom()
  const retry = page.getByText('重试下一页')
  await expect(retry).toBeVisible()
  await expect(page.getByLabel('共享口令')).toHaveValue('IS2.P.item-1.2')
  await page.evaluate(() => {
    window.hubProbe.failPart = undefined
    window.hubProbe.hold = 'page'
  })
  await retry.click()
  await expect(page.getByText('正在读取下一页…')).toBeVisible()
  await bottom()
  await list.evaluate((node) => node.dispatchEvent(new Event('scroll')))
  await page.evaluate(() => window.hubProbe.resume())
  const second = list.locator('[data-row="24"]')
  await expect(second).toHaveCount(1)
  await expect(list.locator('button')).toHaveCount(24)
  const next = [...initial, 'cloudflare/page1', 'cloudflare/page1']
  expect(await state()).toEqual({ batches: [batch(0)], parts: next, calls: [] })
  await second.click()
  await expect(page.getByRole('slider')).toBeVisible()
  await second.press('PageDown')
  await expect(list.locator('[data-row="48"]')).toBeFocused()
  await expect(page.getByRole('slider')).toBeVisible()
  expect(await state()).toEqual({
    batches: [batch(0), batch(24), batch(48)],
    parts: [...next, 'cloudflare/page2'],
    calls: ['preview:item-25', 'preview:item-49'],
  })
  await page.keyboard.press('PageUp')
  await expect(list.locator('[data-row="24"]')).toBeFocused()
  await page.getByLabel('共享库来源').selectOption('official')
  await expect(page.getByLabel('搜索共享库')).toHaveValue('IS2.P.item-25.2')
  await expect(page.getByRole('slider')).toBeVisible()
  await expect(page.getByLabel('共享口令')).toHaveValue('IS2.P.item-25.2')
  expect((await state()).parts.slice(-3)).toEqual(['official/start', 'official/search', 'official/page1'])
  expect(await page.evaluate(() => window.hubProbe.statsCalls.some((s) => s.includes('/official/')))).toBe(
    false,
  )
})

test('共享库分页 · 搜索表重试与复用、历史版本、缺图下载和本地排行', async ({ page }) => {
  await page.evaluate(() => {
    window.hubProbe.paged = true
    window.hubProbe.failPart = 'search'
  })
  await page.getByText('preset').click()
  const search = page.getByLabel('搜索共享库')
  const selected = page.locator('.hub-title strong')
  const parts = () => page.evaluate(() => window.hubProbe.parts.filter((s) => !s.includes('/image')))
  await page.getByLabel('资源分类').selectOption('独立分类')
  await expect(page.getByText(/无法读取检索表/)).toBeVisible()
  await page.evaluate(() => {
    window.hubProbe.failPart = undefined
  })
  await page.getByText('重试检索').click()
  await expect(selected).toHaveText('样例3000')
  await expect(page.getByText('无预览图')).toBeVisible()
  const loaded = ['cloudflare/start', 'cloudflare/search', 'cloudflare/search', 'cloudflare/page124']
  expect(await parts()).toEqual(loaded)
  await search.fill('IS2.P.item-3000.1')
  await expect(selected).toHaveText('早期版本')
  await expect(page.getByText('无预览图')).toBeVisible()
  expect(await parts()).toEqual([...loaded, 'cloudflare/page125'])
  await search.fill('样例')
  await expect(page.getByText('共 3000 项')).toBeVisible()
  await expect(page.locator('.hub-list button')).toHaveCount(24)
  await search.press('ArrowDown')
  await page.keyboard.press('End')
  await expect(page.locator('[data-row="2999"]')).toBeFocused()
  await expect(selected).toHaveText('样例3000')
  await page.getByLabel('共享库排序').selectOption('downloads')
  await expect(selected).toHaveText('样例2999')
  await expect(page.getByRole('slider')).toBeVisible()
  const batches = await page.evaluate(() => window.hubProbe.batches)
  expect(batches.filter((item) => item === null)).toHaveLength(1)
  expect(batches).toContainEqual(['item-3000.1'])
  expect(batches).toContainEqual(['item-3000.2'])
  expect(await page.evaluate(() => window.hubProbe.rankings)).toEqual([])
  await search.fill('IS2.P.item-3000.2')
  await expect(selected).toHaveText('样例3000')
  await page.getByText('下载到本地').click()
  await expect(page.locator('.hub-dialog')).toHaveCount(0)
  expect(await page.evaluate(() => window.hubProbe.imports)).toEqual([
    '样例3000|IS2.P.item-3000.2|独立分类|false',
  ])
  expect((await parts()).filter((s) => s.endsWith('/search'))).toHaveLength(2)
})

test('共享库分页 · 社区排行按页取数，筛选只传位置，不重复下载详情或统计', async ({ page }) => {
  await page.evaluate(() => {
    window.hubProbe.paged = true
    window.hubProbe.community = true
  })
  await page.getByText('preset').click()
  const sort = page.getByLabel('共享库排序')
  const selected = page.locator('.hub-title strong')
  const list = page.locator('.hub-list')
  const directory = () => page.evaluate(() => window.hubProbe.parts.filter((s) => !s.includes('/image')))
  const ratings = () => page.evaluate(() => window.hubProbe.rankings)
  await expect(page.getByText('社区统计')).toBeVisible()
  await sort.selectOption('downloads')
  await expect(selected).toHaveText('样例3000')
  await expect(page.locator('.hub-downloads')).toHaveText('3000')
  await expect(page.getByText('无预览图')).toBeVisible()
  await list.evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await list.locator('[data-row="24"]').click()
  await expect(selected).toHaveText('样例2976')
  await expect(page.locator('.hub-downloads')).toHaveText('2976')
  await expect(page.getByRole('slider')).toBeVisible()
  await page.getByRole('button', { name: '点赞', exact: true }).click()
  await expect(page.getByRole('button', { name: '取消点赞' })).toHaveText('4')
  await list.locator('[data-row="24"]').focus()
  await page.keyboard.press('Home')
  await expect(page.locator('.hub-downloads')).toHaveText('3000')
  await sort.selectOption('likes')
  await expect(selected).toHaveText('样例1')
  await sort.selectOption('rating')
  await expect(selected).toHaveText('样例3000')
  expect((await ratings()).map((r) => [r.order, r.after, r.include])).toEqual([
    ['downloads', undefined, undefined],
    ['downloads', '2977_23', undefined],
    ['likes', undefined, undefined],
    ['rating', undefined, undefined],
  ])
  expect(await directory()).toEqual(['cloudflare/start'])
  await page.getByRole('button', { name: '远景' }).click()
  await expect(page.getByText('共 2 项')).toBeVisible()
  await page.getByLabel('搜索共享库').fill('样例2999 Luna')
  await expect(selected).toHaveText('样例2999')
  await expect(page.getByRole('slider')).toBeVisible()
  const filtered = (await ratings()).slice(-2)
  expect(filtered.map((r) => r.include)).toEqual(['0'.repeat(749) + 'c', '0'.repeat(749) + '4'])
  expect(JSON.stringify(filtered)).not.toMatch(/远景|样例|Luna/)
  await page.getByText('下载到本地').click()
  await expect(page.locator('.hub-dialog')).toHaveCount(0)
  expect(await page.evaluate(() => window.hubProbe.imports)).toEqual(['样例2999|IS2.P.item-2999.2|风光|true'])
  expect(await directory()).toEqual(['cloudflare/start', 'cloudflare/search'])
  expect(await page.evaluate(() => window.hubProbe.batches)).toEqual([batch(0)])
})

test('共享库分页 · 排行请求失败可重试，切至 GitHub 丢弃旧排名且不补发全库请求', async ({ page }) => {
  await page.evaluate(() => {
    window.hubProbe.paged = true
    window.hubProbe.community = true
    window.hubProbe.failPart = 'rank'
  })
  await page.getByText('preset').click()
  await page.getByLabel('共享库排序').selectOption('downloads')
  await expect(page.getByText(/排行请求失败/)).toBeVisible()
  await page.evaluate(() => {
    window.hubProbe.failPart = undefined
  })
  await page.getByText('重试排行').click()
  await expect(page.locator('.hub-title strong')).toHaveText('样例3000')
  await page.evaluate(() => {
    window.hubProbe.hold = 'rank'
  })
  await page.locator('.hub-list').evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await expect(page.getByText('正在读取下一页…')).toBeVisible()
  await page.getByLabel('共享库来源').selectOption('official')
  await expect(page.getByText('无预览图')).toBeVisible()
  await page.evaluate(() => window.hubProbe.resume())
  await expect(page.locator('.hub-feedback, .hub-metric, .hub-page-note')).toHaveCount(0)
  await expect(page.getByLabel('共享口令')).toHaveValue('IS2.P.item-3000.2')
  const state = await page.evaluate(() => window.hubProbe)
  expect(state.statsCalls).toEqual(['preset/cloudflare/list', ...Array(3).fill('preset/cloudflare/rank')])
  expect(state.batches).toEqual([batch(0)])
  expect(state.parts).not.toContain('cloudflare/search')
})

test('共享库分页 · 快速搜索丢弃迟到详情，预览超时仍只下载一次', async ({ page }) => {
  await page.evaluate(() => {
    window.hubProbe.paged = true
    window.hubProbe.hold = 'page'
  })
  await page.getByText('preset').click()
  const search = page.getByLabel('搜索共享库')
  await search.fill('样例2999')
  await expect.poll(() => page.evaluate(() => window.hubProbe.parts)).toContain('cloudflare/page124')
  await search.fill('IS2.P.item-2.2')
  await page.evaluate(() => {
    window.hubProbe.hold = 'preview'
    window.hubProbe.resume()
  })
  await expect.poll(() => page.evaluate(() => window.hubProbe.calls)).toEqual(['preview:item-2'])
  await page.getByText('下载到本地').click()
  await expect(page.locator('.hub-dialog')).toHaveCount(0)
  await page.evaluate(() => window.hubProbe.resume())
  const state = await page.evaluate(() => window.hubProbe)
  expect(state.calls).toEqual(['preview:item-2', 'preset:item-2'])
  expect(state.imports).toEqual(['样例2|IS2.P.item-2.2|人像|false'])
  expect(state.parts.filter((s) => s.endsWith('/search'))).toHaveLength(1)
})

test('共享库分页 · 工作流关闭后中止详情后续读取，快速下载复用未完成的预览', async ({ page }) => {
  await page.evaluate(() => {
    window.hubProbe.paged = true
    window.hubProbe.hold = 'page'
  })
  const open = page.getByText('workflow', { exact: true })
  await open.click()
  const download = page.getByText('下载到本地')
  await download.click()
  await expect.poll(() => page.evaluate(() => window.hubProbe.parts)).toContain('cloudflare/page125')
  await page.getByLabel('关闭共享库').click()
  await page.evaluate(() => {
    window.hubProbe.resume()
    window.hubProbe.hold = 'preview'
  })
  await open.click()
  await page.getByLabel('搜索共享库').fill('IS2.W.item-2999.2')
  await expect(page.getByLabel('共享口令')).toHaveValue('IS2.W.item-2999.2')
  await download.click()
  await expect.poll(() => page.evaluate(() => window.hubProbe.calls)).toContain('preview:item-2999')
  await page.evaluate(() => window.hubProbe.resume())
  await expect(page.locator('.hub-dialog')).toHaveCount(0)
  const state = await page.evaluate(() => window.hubProbe)
  expect(state.calls.sort()).toEqual(['preview:item-2999', 'workflow:item-2999'])
  expect(state.imports).toEqual(['样例2999|IS2.W.item-2999.2|true'])
  expect(state.updates).toEqual(['workflow/cloudflare/item-2999.2/download/true'])
})

test('共享库分页 · 自建源新版使用社区分页排行，旧版普通统计按 24 条取数', async ({ page }) => {
  await page.evaluate((id) => {
    window.hubProbe.paged = true
    window.hubProbe.active.preset = id
  }, groupSource)
  const open = page.getByText('preset', { exact: true })
  await open.click()
  await page.getByLabel('共享库排序').selectOption('downloads')
  await expect(page.getByLabel('共享口令')).toHaveValue('IS2.P.item-3000.2.' + groupSource)
  await expect(page.locator('.hub-downloads')).toHaveText('3000')
  await page.getByLabel('关闭共享库').click()
  expect(await page.evaluate(() => window.hubProbe.statsCalls)).toEqual([
    'preset/' + groupSource + '/list',
    'preset/' + groupSource + '/rank',
  ])
  await page.evaluate(() => {
    window.hubProbe.paged = false
    window.hubProbe.legacy = true
  })
  await open.click()
  await expect(page.getByText('共 3000 项')).toBeVisible()
  await expect(page.locator('.hub-list button')).toHaveCount(24)
  await expect(page.getByText('社区统计')).toBeVisible()
  await page.getByLabel('搜索共享库').press('ArrowDown')
  await page.keyboard.press('PageDown')
  await expect(page.locator('[data-row="24"]')).toBeFocused()
  await expect
    .poll(() => page.evaluate(() => window.hubProbe.batches))
    .toEqual([batch(0), batch(0), batch(24)])
  expect(await page.evaluate(() => window.hubProbe.rankings)).toHaveLength(1)
})
