import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { createInspector } from '../../desktop/inspector.cjs'

const home = { id: 11, workArea: { x: 0, y: 32, width: 1920, height: 1008 }, scaleFactor: 1 }
const side = { id: 22, workArea: { x: -1440, y: -110, width: 1440, height: 900 }, scaleFactor: 1.5 }
const request = { url: 'about:blank', frameName: 'ImageStrideInspector', features: 'popup=yes' }
type Rect = typeof home.workArea

function mockWindow(box: Rect) {
  const webContents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler(fn: (d: unknown) => any) {
      this.open = fn
    },
    open: (_d: unknown): any => assert.fail('尚未注册窗口规则'),
  })
  return Object.assign(new EventEmitter(), {
    webContents,
    box,
    closed: false,
    focused: false,
    minimized: false,
    maximized: false,
    isDestroyed() {
      return this.closed
    },
    isMinimized() {
      return this.minimized
    },
    isMaximized() {
      return this.maximized
    },
    restore() {
      this.minimized = false
    },
    unmaximize() {
      this.maximized = false
    },
    focus() {
      this.focused = true
    },
    show() {},
    destroy() {
      this.closed = true
      this.emit('closed')
    },
    getBounds() {
      return this.box
    },
    getNormalBounds() {
      return this.box
    },
    setMinimumSize() {},
    setBounds(bounds: Rect) {
      this.box = bounds
      this.emit('moved')
    },
  })
}

function fixture(initial?: unknown, displays = [home, side]) {
  const screen = Object.assign(new EventEmitter(), {
    displays,
    enabled: true,
    getAllDisplays() {
      return this.displays
    },
    getDisplayMatching(box: Rect) {
      const x = box.x + box.width / 2
      return this.displays.find(({ workArea: a }) => a.x <= x && x < a.x + a.width) ?? home
    },
  })
  const main = mockWindow(home.workArea)
  const inspector = createInspector(main, screen, initial, () => screen.enabled)
  const open = () => {
    const opts = main.webContents.open(request).overrideBrowserWindowOptions
    const { x, y, width, height } = opts
    const child = mockWindow({ x, y, width, height })
    main.webContents.emit('did-create-window', child)
    return child
  }
  return { screen, main, inspector, open }
}

function within(box: Rect, area: Rect) {
  assert.ok(box.x >= area.x && box.x + box.width <= area.x + area.width)
  assert.ok(box.y >= area.y && box.y + box.height <= area.y + area.height)
}

test('只允许编辑器请求单一的空白参数窗口，拒绝嵌套、导航和额外窗口选项', () => {
  const { screen, main, open, inspector } = fixture()
  const wc = main.webContents
  screen.enabled = false
  assert.equal(wc.open(request).action, 'deny')
  screen.enabled = true
  for (const bad of [
    { url: 'stride://editor/index.html' },
    { frameName: '_blank' },
    { postBody: {} },
    { features: 'frame=no' },
  ])
    assert.equal(wc.open({ ...request, ...bad }).action, 'deny')
  const approved = wc.open(request)
  assert.equal(approved.action, 'allow')
  assert.equal(approved.outlivesOpener, false)
  assert.equal(approved.overrideBrowserWindowOptions.frame, true)
  const child = open()
  assert.equal(wc.open(request).action, 'deny')
  assert.equal(child.webContents.open(request).action, 'deny')
  for (const event of ['will-frame-navigate', 'will-navigate', 'will-redirect']) {
    let blocked = false
    child.webContents.emit(event, { preventDefault: () => (blocked = true) })
    assert.ok(blocked)
  }
  wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
  assert.ok(!child.closed)
  wc.emit('render-process-gone')
  assert.ok(child.closed)
  assert.equal(screen.listenerCount('display-removed'), 0)
  assert.equal(inspector.move(), false)
  const reopened = open()
  main.destroy()
  assert.ok(reopened.closed)
})

test('参数窗优先放到左侧副屏，移动、关闭及再次启动均保留相对位置和尺寸', () => {
  const { open, inspector } = fixture()
  const child = open()
  within(child.box, side.workArea)
  assert.ok(child.box.x < 0)
  assert.equal(child.box.width, 420)
  assert.ok(inspector.move())
  assert.ok(child.focused)
  within(child.box, home.workArea)
  assert.ok(inspector.move())
  const box = { x: -960, y: 10, width: 480, height: 660 }
  child.setBounds(box)
  child.emit('close')
  child.destroy()
  assert.deepEqual(inspector.placement(), { display: side.id, x: 0.5, y: 0.5, width: 480, height: 660 })
  assert.deepEqual(open().box, box)
  const resized = { ...side, scaleFactor: 1.25, workArea: { x: 1920, y: 20, width: 1600, height: 1020 } }
  const next = fixture(inspector.placement(), [home, resized]).open()
  assert.deepEqual(next.box, { x: 2480, y: 200, width: 480, height: 660 })
})

test('旋转屏幕、断开副屏和单屏找回时，边界留在可见工作区内', () => {
  const { screen, open, inspector } = fixture()
  const child = open()
  const small = { ...side, workArea: { x: -700, y: 0, width: 700, height: 580 } }
  screen.displays = [home, small]
  screen.emit('display-metrics-changed')
  within(child.box, small.workArea)
  child.minimized = true
  screen.displays = [home]
  screen.emit('display-removed')
  within(child.box, home.workArea)
  assert.ok(!child.minimized)
  child.setBounds({ ...child.box, x: -1234, y: 99999 })
  assert.equal(inspector.move(), false)
  within(child.box, home.workArea)
  assert.ok(child.focused)
  within(fixture({ display: 22, x: -4, y: 8, width: 9000, height: 7000 }, [home]).open().box, home.workArea)
  within(fixture({ display: 22, x: 0, y: 0, width: 'bad', height: 12 }).open().box, side.workArea)
})

test('空白参数窗没有预加载桥接，原生移屏命令仅在编辑器中可用', () => {
  const source = readFileSync(new URL('../../desktop/preload.cjs', import.meta.url), 'utf8')
  function preload(href: string) {
    const values: Record<string, any> = {}
    runInNewContext(source, {
      process: { argv: [] },
      location: { href },
      require: () => ({
        contextBridge: { exposeInMainWorld: (key: string, value: unknown) => (values[key] = value) },
        ipcRenderer: { invoke: (channel: string) => channel },
      }),
    })
    return values
  }
  assert.deepEqual(preload('about:blank'), {})
  assert.deepEqual(preload('stride://editor/other.html'), {})
  assert.deepEqual(Object.keys(preload('stride://editor/agreement.html')), ['imageStrideAgreement'])
  assert.equal(preload('stride://editor/index.html').imageStride.moveInspector(), 'studio:moveInspector')
  assert.equal(preload('stride://editor/index.html').imageStride.previewMemory(), 'studio:previewMemory')
})
