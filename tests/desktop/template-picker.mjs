import assert from 'node:assert/strict'
import { saveWorkflow, startWorkflow, workflows } from '../../src/engine/generation/workflow.ts'
import { generationLinks } from '../../src/features/generation/shortcuts.ts'
import { expect } from './session.mjs'

// A named tool can still be tested offline as a portable recipe. Match the
// active machine settings so CUDA scenarios retain their chosen memory plan.
async function importTool(dialog, name) {
  const tool = Object.values(generationLinks)
    .map(({ entry }) => startWorkflow(entry))
    .find((row) => row.name === name)
  assert.ok(tool, '没有对应的工作流工具 ' + name)
  const engine = await dialog.locator('.gw-engine strong').innerText()
  const variant = engine.includes('INT4') ? 'turbo4' : engine.includes('标准版') ? 'standard' : 'turbo'
  const size = dialog.getByLabel('生成分辨率')
  const automatic = (await size.inputValue()) === 'auto'
  const resolution = Number((await size.locator('option:checked').textContent()).match(/\d+/)[0])
  await dialog.getByLabel('工作流文件').setInputFiles({
    name: name + '.isflow',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(saveWorkflow({ ...tool, variant, resolution })),
  })
  await expect(dialog.getByRole('button', { name: '选择工作流', exact: true })).toHaveText(name)
  if (automatic) await size.selectOption('auto')
}

export async function pickTemplate(dialog, name) {
  const picker = dialog.getByRole('button', { name: '选择工作流', exact: true })
  await picker.click()
  const gallery = dialog.getByRole('dialog', { name: '工作流库', exact: true })
  const row = gallery.getByRole('button', { name, exact: true })
  if (!workflows.some((item) => item.name === name) && !(await row.count())) {
    await gallery.getByRole('button', { name: '收起工作流库', exact: true }).click()
    await importTool(dialog, name)
  } else {
    await row.click()
    await expect(gallery).toHaveCount(0)
    await expect(picker).toHaveText(name)
  }
  await expect(dialog.locator('.gw-job')).toHaveCount(0)
}
