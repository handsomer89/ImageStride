import assert from 'node:assert/strict'
import test from 'node:test'
import { movePanel, panelOrder, railTarget } from '../../src/features/editor/panelOrder.ts'

const names = ['调色', '人像', '衣物', '背景', '曲线', '预设', '历史']

test('精修分类沿用已有顺序，去除重复和失效项，新分类仍可访问', () => {
  assert.deepEqual(panelOrder(names), names)
  assert.deepEqual(panelOrder(names, []), names)
  const saved = Object.freeze(['人像', '预设', '人像', '旧分类', '调色'])
  const order = panelOrder(names, saved)
  assert.deepEqual(order, ['人像', '预设', '调色', '衣物', '背景', '曲线', '历史'])
  assert.deepEqual(panelOrder(names, order), order)
  assert.deepEqual(panelOrder(names, '人像' as unknown as string[]), names)
})

test('移除质感和右栏预设后保留所有其他分类的自定义顺序', () => {
  const available = ['调色', '人像', '衣物', '混色', '曲线', '局部', '背景', '光影', '后调色', '图层', '历史']
  const saved = ['光影', '曲线', '质感', '调色', '预设', '图层', '混色', '衣物', '背景', '后调色', '局部', '历史', '人像']
  assert.deepEqual(panelOrder(available, saved), saved.filter((name) => !['质感', '预设'].includes(name)))
})

test('拖动或键盘调整只移动目标分类，越界及原位不触发更新', () => {
  const previous = names.slice()
  const down = movePanel(names, names, 0, 3)
  assert.deepEqual(down, ['人像', '衣物', '背景', '调色', '曲线', '预设', '历史'])
  assert.deepEqual(movePanel(down, down, 3, 0), previous)
  assert.deepEqual(names, previous)
  assert.equal(movePanel(names, names, 0, -1), names)
  assert.equal(movePanel(names, names, 0, 0), names)
  assert.equal(movePanel(names, names, names.length - 1, names.length), names)
  assert.equal(movePanel(names, names, -1, 1), names)
})

test('在隐藏了部分分类的工作区调整顺序，隐藏项原位置保留', () => {
  const visible = names.filter((name) => !['衣物', '背景'].includes(name))
  const moved = movePanel(names, visible, 4, 1)
  assert.deepEqual(moved, ['调色', '历史', '衣物', '背景', '人像', '曲线', '预设'])
  assert.deepEqual(visible, ['调色', '人像', '曲线', '预设', '历史'])
})

test('短窗滚动、边缘拖动、停靠方向与松开取消按按钮实际位置判断', () => {
  const buttons = [
    { top: -4, bottom: 44 },
    { top: 46, bottom: 94 },
    { top: 96, bottom: 144 },
    { top: 146, bottom: 194 },
  ]
  for (const left of [0, 1220]) {
    const bounds = { left, right: left + 50, top: 50, bottom: 166 }
    assert.equal(railTarget(left + 25, 51, bounds, buttons), 1)
    assert.equal(railTarget(left + 25, 95, bounds, buttons), 2)
    assert.equal(railTarget(left - 8, 150, bounds, buttons), 3)
    assert.equal(railTarget(left + 58, 170, bounds, buttons), 3)
    assert.equal(railTarget(left + 25, 20, bounds, buttons), -1)
    assert.equal(railTarget(left + 25, 205, bounds, buttons), -1)
    assert.equal(railTarget(left - 46, 75, bounds, buttons), -1)
    assert.equal(railTarget(left + 90, 75, bounds, buttons), -1)
  }
})
