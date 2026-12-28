import assert from 'node:assert/strict'
import test from 'node:test'
import { FacePatchUnavailable } from '../../src/engine/portrait/subjects.ts'
import { skinFailure, skinNotice } from '../../src/features/portrait/naturalSkin.ts'
import { changeLanguage, locale } from '../../src/i18n/index.ts'

test('自然美肤只列出未更新的步骤，保留基础调整，重试说明随语言切换', () => {
  const issue = skinFailure('AI 祛瑕', Error("Error invoking remote method 'studio:inference': Error: 推理超时"))
  assert.equal(skinNotice([]), '')
  const message = skinNotice([issue])
  assert.match(message, /已应用磨皮和基础肤色调整。AI 祛瑕（推理超时） 未更新，保留原设置。.*自然美肤.*重试/)
  assert.doesNotMatch(message, /AI 匀肤|studio:/)
  const previous = locale()
  try {
    changeLanguage('en-US')
    const english = skinNotice([issue, skinFailure('AI 匀肤', Error('推理超时'))])
    assert.match(english, /AI Blemish Removal, AI Even Skin Tone \(Inference timed out\)/)
    assert.match(english, /Previous settings kept.*Natural Skin/)
    assert.doesNotMatch(english, /[\u4e00-\u9fff]/)
  } finally {
    changeLanguage(previous)
  }
})

test('区分人脸尺寸、任务繁忙、推理恢复与资源限制，未确认的错误不显示路径或猜测原因', () => {
  const notice = (error: Error) => skinNotice([skinFailure('AI 匀肤', error)])
  assert.match(notice(new FacePatchUnavailable()), /人脸太小.*手动点修/)
  assert.match(notice(Error('请稍后重试，当前有多项任务')), /本机任务繁忙.*重试/)
  assert.match(notice(Error('本地推理正在恢复，请稍后重试')), /正在恢复.*重试/)
  assert.match(notice(Error('可用内存不足')), /释放内存/)
  assert.match(notice(Error('模型校验失败，请在模型中心修复')), /模型中心修复/)
  assert.doesNotMatch(notice(Error('本地模型运行失败，请检查可用内存或在模型中心重新安装')), /内存不足/)
  const mixed = skinNotice([
    skinFailure('AI 祛瑕', Error('推理超时')),
    skinFailure('AI 匀肤', Error("Error invoking remote method 'studio:inference': Error: C:/private/photo.raw")),
  ])
  assert.match(mixed, /AI 祛瑕（推理超时）、AI 匀肤 未更新/)
  assert.doesNotMatch(mixed, /private|\.raw|studio:|内存|模型校验/)
})

test('取消时不将失败当作已应用，取消原因不带本机路径', () => {
  for (const error of [Error('已取消'), new DOMException('private', 'AbortError')])
    assert.throws(() => skinFailure('AI 匀肤', error), { message: '已取消' })
})
