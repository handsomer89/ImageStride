import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  writeFileSync,
  unlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createAgreement, termsAt } from '../../desktop/agreement.cjs'
import { installerText } from '../../desktop/installer/agreement.cjs'

test('随附许可为 CC BY-NC-SA 4.0 全文，安装器保留两份正文及其顺序', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url))
  const { agreement, license, licenseHash } = termsAt(root)
  // https://creativecommons.org/licenses/by-nc-sa/4.0/legalcode.txt (LF, one final newline)
  assert.equal(licenseHash, '1349a4b6148492b44f629e64eed676612e234fe9a839e4f3b277c1482c8849f1')
  assert.ok(agreement.includes('ImageStride © 2026 handsomer89'))
  assert.ok(agreement.includes('https://creativecommons.org/licenses/by-nc-sa/4.0/'))
  assert.ok(agreement.includes('CC BY-NC-SA 4.0'))
  assert.ok(agreement.includes('非商业研究或评估'))
  assert.ok(agreement.includes('匹配条目在目录中的位置'))
  assert.ok(agreement.includes('安装向导只记录模型偏好。确认协议后，仍需在应用内单独确认才会下载模型'))
  assert.ok(agreement.includes('桌面版默认关闭 RAW 启动缓存'))
  assert.ok(agreement.includes('设置 → 高级设置 → RAW 启动缓存'))
  assert.equal(
    installerText(root),
    '\uFEFF' + [agreement, '软件许可证 / LICENSE · CC BY-NC-SA 4.0', license].join('\n\n').replaceAll('\n', '\r\n'),
  )
})

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'imagestride-agreement-'))
  const file = join(dir, 'agreement.json')
  const terms = join(dir, 'USER_AGREEMENT.txt')
  const license = join(dir, 'LICENSE')
  writeFileSync(terms, '\uFEFF测试\r\n</section><img src="x">{{script}} & 1')
  writeFileSync(license, '许可文本')
  t.after(() => {
    for (const name of [terms, license, file]) if (existsSync(name)) unlinkSync(name)
    rmdirSync(dir)
  })
  const app = { getAppPath: () => dir, getVersion: () => '0.6.0' }
  function begin(closeDuringLoad = false) {
    const gate = createAgreement({ app, dir })
    const mainFrame = { url: gate.url }
    const webContents = Object.assign(new EventEmitter(), { mainFrame })
    let closed = false
    const win = Object.assign(new EventEmitter(), {
      webContents,
      isDestroyed: () => closed,
      async loadURL(url: string) {
        assert.equal(url, gate.url)
        if (closeDuringLoad) {
          win.emit('close')
          throw Object.assign(Error('ERR_FAILED (-2)'), { code: 'ERR_FAILED' })
        }
      },
      close() {
        closed = true
        this.emit('closed')
      },
    })
    const routes = new Map()
    const result = gate.require(win, {
      handle: (key: string, fn: unknown) => routes.set(key, fn),
      removeHandler: (key: string) => routes.delete(key),
    })
    const choose = (value: unknown, frame = mainFrame) =>
      routes.get('studio:agreement')({ sender: webContents, senderFrame: frame }, value)
    return { win, gate, choose, result, routes }
  }
  return { app, dir, file, terms, license, begin }
}

test('协议仅向主窗口的当前文档开放。拒绝、关闭、渲染中止均不写入同意记录', async (t) => {
  const { begin, file } = fixture(t)
  const { gate, choose, result, win, routes } = begin()
  const page = gate.page()
  const text = await page.text()
  assert.match(text, /测试\n&lt;\/section&gt;&lt;img src="x"&gt;\{\{script\}\} &amp; 1/)
  assert.match(text, /许可文本/)
  assert.doesNotMatch(text, /<img src=/)
  assert.match(page.headers.get('Content-Security-Policy'), /default-src 'none'/)
  assert.equal(gate.accepted, false)
  assert.throws(() => choose('true'))
  assert.throws(() => choose(true, { url: gate.url }))
  win.webContents.mainFrame.url = 'stride://editor/index.html'
  assert.throws(() => choose(true))
  win.webContents.mainFrame.url = gate.url
  choose(false)
  assert.equal(await result, false)
  assert.equal(win.isDestroyed(), true)
  assert.equal(routes.size, 0)
  const other = begin()
  other.win.close()
  assert.equal(await other.result, false)
  const loading = begin(true)
  assert.equal(await loading.result, false)
  assert.equal(loading.routes.size, 0)
  const crashed = begin()
  crashed.win.webContents.emit('render-process-gone')
  assert.equal(await crashed.result, false)
  assert.equal(existsSync(file), false)
})

test('同意取决于两份正文。没有内容变化的版本升级与换行变更无需再确认', async (t) => {
  const { begin, terms, license, app, file } = fixture(t)
  const first = begin()
  assert.equal(first.choose(true), true)
  assert.equal(await first.result, true)
  assert.equal(first.gate.accepted, true)
  assert.equal(first.gate.page().status, 404)
  assert.equal(first.routes.size, 0)
  const record = readFileSync(file, 'utf8')
  assert.equal(JSON.parse(record).version, '0.6.0')
  app.getVersion = () => '0.6.1'
  writeFileSync(terms, readFileSync(terms, 'utf8').slice(1).replaceAll('\r\n', '\n'))
  const same = begin()
  assert.equal(await same.result, true)
  assert.equal(same.routes.size, 0)
  for (const path of [license, terms]) {
    writeFileSync(path, '下一版条款')
    const updated = begin()
    assert.equal(updated.gate.accepted, false)
    assert.match(await updated.gate.page().text(), /条款已更新/)
    const original = readFileSync(file)
    updated.choose(false)
    assert.equal(await updated.result, false)
    assert.deepEqual(readFileSync(file), original)
    const accepted = begin()
    accepted.choose(true)
    assert.equal(await accepted.result, true)
    assert.equal(await begin().result, true)
  }
  const valid = JSON.parse(readFileSync(file, 'utf8'))
  for (const record of [
    '{',
    JSON.stringify({ ...valid, accepted: false }),
    JSON.stringify({ ...valid, acceptedAt: 1 }),
  ]) {
    writeFileSync(file, record)
    const broken = begin()
    assert.equal(broken.gate.accepted, false)
    broken.win.close()
    assert.equal(await broken.result, false)
  }
})

test('同意记录写入失败时原地重试，缺失、空白或错误编码的协议无法启动', async (t) => {
  const { begin, file, dir, license } = fixture(t)
  mkdirSync(file)
  const { choose, gate, result, routes } = begin()
  try {
    assert.equal(choose(true), false)
    assert.equal(gate.accepted, false)
    assert.equal(routes.size, 1)
    assert.equal(readdirSync(dir).length, 3)
  } finally {
    rmdirSync(file)
  }
  assert.equal(choose(true), true)
  assert.equal(await result, true)
  writeFileSync(license, Buffer.from([255, 224, 0]))
  assert.throws(() => termsAt(dir))
  writeFileSync(license, '\n\t')
  assert.throws(begin)
  unlinkSync(license)
  assert.throws(begin)
})
