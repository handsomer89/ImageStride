import assert from 'node:assert/strict'
import test from 'node:test'
import {
  readPreferences,
  saveLayout,
  sameLayout,
  positions,
  standard,
  starters,
  dockPatch,
  type Layout,
} from '../../src/features/workspace/layout.ts'
import { arrange, dockAt, floatAt, floatingBox } from '../../src/features/workspace/geometry.ts'

test('工作区只读白名单字段，拒绝坏配置，保留命名布局和独立窗口偏好', () => {
  const defaults = readPreferences('bad')
  assert.deepEqual(defaults.edit, standard)
  assert.equal(defaults.edit.external, false)
  const p = readPreferences(
    JSON.stringify({
      edit: {
        tools: 'bottom',
        panel: 'left',
        external: true,
        film: 'top',
        filmHeight: 15000,
        order: ['调色', '调色', 3, '人像'],
        unrelatedUrl: 'x',
        collapsed: 1,
        floating: { x: -100, y: 2, width: 1000, height: null },
      },
      discarded: { panel: 'floating', hideTools: true },
      saved: [
        {},
        null,
        { name: '  ', value: {} },
        { name: ' Old ', value: { tools: 'top' } },
        { name: 'Old', value: null },
      ],
    }),
  )
  assert.equal(p.edit.tools, 'left')
  assert.equal(p.edit.panel, 'left')
  assert.equal(p.edit.filmHeight, 250)
  assert.deepEqual(p.edit.floating, { x: 0, y: 1, width: 600, height: 640 })
  assert.deepEqual(p.edit.order, ['调色', '人像'])
  assert.equal(p.edit.collapsed, false)
  assert.equal('unrelatedUrl' in p.edit, false)
  assert.equal(p.edit.external, true)
  assert.ok(!('discarded' in p))
  assert.equal(p.saved.length, 1)
  assert.equal(p.saved[0].value.tools, 'top')
  const named = saveLayout(p, ' Old ', p.edit)
  assert.equal(saveLayout(named, ' ', named.edit), named)
  assert.equal(named.saved.length, 1)
  assert.equal(named.saved[0].name, 'Old')
  const other = saveLayout(named, ' 竖拍 ', standard)
  assert.equal(other.saved.length, 2)
  assert.ok(!sameLayout(p.edit, { ...p.edit, external: false }))
  assert.ok(sameLayout(readPreferences(JSON.stringify(other)).saved[1].value, p.edit))
})

test('四套起点及任意组合都为照片留出空间，胶片条和侧栏不会重叠挤出画布', () => {
  for (const room of [
    { width: 1024, height: 623 },
    { width: 1440, height: 849 },
    { width: 2560, height: 1340 },
  ]) {
    for (const { value } of starters) assert.ok(arrange(value, room).photo.width >= 450)
    const area = room.width * room.height
    for (const tools of positions.tools)
      for (const panel of positions.panel)
        for (const film of positions.film)
          for (const presets of positions.presets) {
            for (const options of [
              {},
              { panelWidth: 599, filmWidth: 280, filmHeight: 250, toolNames: true },
              { collapsed: true, filmCollapsed: true, hideTools: true },
            ]) {
              const l: Layout = { ...standard, ...options, tools, panel, film, presets }
              const g = arrange(l, room, true)
              const boxes = [
                g.photo,
                ...Object.entries(g.boxes)
                  .filter(([id]) => id !== 'panel' || panel !== 'floating')
                  .map(([, box]) => box),
              ]
              assert.equal(
                boxes.reduce((sum, b) => sum + b.width * b.height, 0),
                area,
              )
              assert.ok(g.photo.width >= 450 && g.photo.height >= 300)
              for (const [i, b] of boxes.entries()) {
                assert.ok(
                  b.width > 0 &&
                    b.height > 0 &&
                    b.x >= 0 &&
                    b.y >= 0 &&
                    b.x + b.width <= room.width &&
                    b.y + b.height <= room.height,
                )
                for (const t of boxes.slice(0, i))
                  assert.ok(
                    t.x >= b.x + b.width ||
                      t.x + t.width <= b.x ||
                      t.y >= b.y + b.height ||
                      t.y + t.height <= b.y,
                  )
              }
            }
          }
  }
})

test('拖动只接受有效落点，浮动位置在屏幕间适配并保持可拖动手柄', () => {
  const room = { width: 1320, height: 799 }
  assert.equal(dockAt('tools', { x: 660, y: 18 }, room), 'top')
  assert.equal(dockAt('tools', { x: 660, y: 789 }, room), undefined)
  assert.equal(dockAt('film', { x: 660, y: 789 }, room), 'bottom')
  assert.equal(dockAt('presets', { x: 16, y: 230 }, room), 'left')
  assert.equal(dockAt('panel', { x: 610, y: 170 }, room), 'floating')
  assert.equal(dockAt('panel', { x: 2300, y: 170 }, room), undefined)
  assert.equal(dockAt('panel', { x: 1268, y: 540 }, room), 'right')
  assert.deepEqual(dockPatch(standard, 'tools', 'bottom'), { tools: 'left', hideTools: false })
  const point = { x: 332, y: 104, width: 364, height: 460 }
  const moved = { ...standard, panel: 'floating' as const, floating: { ...point, ...floatAt(room, point) } }
  assert.deepEqual(floatingBox(moved, room), point)
  const oversized = { ...moved, floating: { ...point, x: 1, y: 1, height: 1200 } }
  const constrained = arrange(oversized, { width: 1024, height: 623 })
  assert.equal(constrained.float.y, 8)
  assert.equal(constrained.float.height, 607)
  assert.equal(arrange(oversized, { width: 1920, height: 1330 }).float.height, 1200)
  assert.equal(arrange({ ...oversized, collapsed: true }, room).float.height, 34)
})

const large = { width: 1440, height: 849 }
const small = { width: 1024, height: 617 }

test('首次进入时隐藏预设，打开后靠左侧工具栏，窄屏关闭或变宽恢复参数面板', () => {
  const layout = readPreferences().edit
  assert.equal(layout.presets, 'left')
  assert.equal(layout.showPresets, false)
  const before = arrange(layout, small, layout.showPresets)
  assert.equal(before.boxes.presets, undefined)
  assert.equal(before.panelCollapsed, false)
  for (const room of [small, large, { width: 1920, height: 1029 }]) {
    const g = arrange(layout, room, true)
    assert.ok(g.dual && g.boxes.presets && g.boxes.tools && g.boxes.panel)
    assert.equal(g.boxes.presets.x, g.boxes.tools.x + g.boxes.tools.width)
    assert.equal(g.boxes.presets.x + g.boxes.presets.width, g.photo.x)
    assert.equal(g.photo.x + g.photo.width, g.boxes.panel.x)
    assert.equal(g.panelCollapsed, room === small)
    if (room === small) assert.equal(g.panel, g.rail)
    else assert.ok(g.panel >= g.panelMin)
  }
  assert.equal(layout.collapsed, false)
  assert.deepEqual(arrange(layout, small, false), before)
})

test('手动停靠与自动布局独立保存，分离参数后预设独占一列', () => {
  const manual = { ...standard, ...dockPatch(standard, 'presets', 'right') }
  const auto = { ...standard, ...dockPatch(standard, 'presets', 'auto') }
  const saved = saveLayout({ edit: manual, saved: [] }, '跟随', auto)
  const restored = readPreferences(JSON.stringify(saved))
  const right = arrange(restored.edit, large, true)
  assert.ok(right.dual && right.boxes.presets)
  assert.equal(right.boxes.presets.x, right.photo.x + right.photo.width)
  assert.equal(arrange(restored.edit, small, true).dual, false)
  const follow = restored.saved[0].value
  assert.equal(follow.presets, 'auto')
  assert.equal(arrange(follow, large, true).dual, false)
  assert.ok(arrange(follow, { width: 1680, height: 1050 }, true).dual)
  const external = arrange(standard, large, true, true)
  assert.ok(external.dual)
  assert.equal(external.boxes.panel, undefined)
  const wide = arrange(standard, large, true)
  assert.equal(external.photo.width - wide.photo.width, wide.panel)
  assert.equal(arrange(standard, large, false, true).photo.width, large.width - 48)
  assert.ok(arrange(standard, small, true, true).dual)
  assert.deepEqual(dockPatch({ ...standard, external: true }, 'panel', 'right'), {
    panel: 'right',
    external: false,
  })
})
