import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

test('安装器自定义中英文文字一一对应，共用动态参数和 NSIS 已选语言', async () => {
  const source = await readFile(new URL('../../desktop/installer/models.nsh', import.meta.url), 'utf8')
  const directory = await readFile(new URL('../../desktop/installer/directory.nsh', import.meta.url), 'utf8')
  const labels = /!insertmacro ISLabel (\w+) "([^"]+)" "([^"]+)"/g
  const names = new Set<string>()
  const args = (text: string) => [...text.matchAll(/\$\d/g)].map((match) => match[0]).sort()
  for (const [, name, zh, en] of source.matchAll(labels)) {
    assert.ok(!names.has(name), name)
    names.add(name)
    assert.match(zh, /\p{Script=Han}/u, name)
    assert.doesNotMatch(en, /\p{Script=Han}/u, name)
    assert.deepEqual(args(en), args(zh), name)
  }
  const controls = source.replace(labels, '') + directory
  const used = new Set([...controls.matchAll(/\$\(IS_(\w+)\)/g)].map((match) => match[1]))
  assert.deepEqual(used, names)
  assert.doesNotMatch(controls, /\p{Script=Han}/u)
  assert.doesNotMatch(controls, /StrCpy\s+\$LANGUAGE/)
  assert.match(source, /LangString IS_\$\{Key\} 2052 "\$\{Chinese\}"/)
  assert.match(source, /LangString IS_\$\{Key\} 1033 "\$\{English\}"/)
})

test('模型页三选一，无硬件预选，说明确认后联网，静默安装及升级不写入偏好', async () => {
  const source = await readFile(new URL('../../desktop/installer/models.nsh', import.meta.url), 'utf8')
  const setup = source.slice(source.indexOf('!macro customPageAfterChangeDir'))
  assert.equal(setup.match(/\$\{NSD_CreateRadioButton\}/g)?.length, 3)
  assert.doesNotMatch(setup, /NSD_CreateCheckBox|NSD_CreateDropList|ISModelAdd/)
  assert.match(source, /首次打开软件时需先接受协议，再确认下载/)
  assert.match(source, /accept the terms and confirm the download at first launch/)
  assert.match(source, /设置 → 高级设置 → 模型与算法/)
  // Win32 Static interprets a single ampersand as an access key.
  assert.match(source, /Settings → Advanced settings → Models && Algorithms/)
  assert.doesNotMatch(source, /GlobalMemoryStatusEx|IS_STANDARD_MEMORY|推荐/)
  assert.match(source, /Page custom ISModelPage ISModelLeave/)
  assert.match(source, /Function ISModelLeave[\s\S]*\$ISModelChoice == ""\s+Abort/)
  for (const name of ['轻量模型', '精细模型', '暂不下载', 'Lightweight models', 'High-detail models', 'Skip for now'])
    assert.ok(source.includes(name))
  for (const tier of ['LIGHT', 'STANDARD'])
    for (const field of ['SIZE', 'COUNT', 'MODELS_ZH', 'MODELS_EN'])
      assert.ok(source.includes('${IS_' + tier + '_' + field + '}'))
  const page = setup.slice(setup.indexOf('Function ISModelPage'), setup.indexOf('nsDialogs::Show'))
  assert.match(page, /\$\{Silent\}[\s\S]*\$\{isUpdated\}\s+Abort/)
  assert.match(page, /\$PerUserInstallationFolder[\s\S]*\$perMachineInstallationFolder != ""\s+Abort/)
  assert.doesNotMatch(page, /StrCpy \$ISModelChoice/)
  assert.match(page, /EnableWindow \$0 0/)
  const install = source.split('!macro customInstall')[1].split('!macroend')[0]
  assert.match(install, /Delete .*model-selection\.ini/)
  assert.match(install, /\$\{AndIfNot\} \$\{Silent\}\s+\$\{AndIfNot\} \$\{isUpdated\}/)
  assert.match(install, /choice=\$ISModelChoice/)
  assert.doesNotMatch(install, /ids=|https?:\/\//)
})

test('安装与卸载保留同页路径、清理默认值，并在删除程序前仅调用授权清理入口', async () => {
  const source = await readFile(new URL('../../desktop/installer/models.nsh', import.meta.url), 'utf8')
  const setup = source.slice(source.indexOf('!macro customPageAfterChangeDir'), source.indexOf('!macro customInstall'))
  assert.equal(setup.match(/^\s*Page custom /gm)?.length, 1)
  assert.equal(setup.match(/\$\{NSD_CreateDirRequest\}/g)?.length, 2)
  assert.equal(setup.match(/\$\{NSD_CreateBrowseButton\}/g)?.length, 2)
  const cleanup = source.slice(source.indexOf('!macro customUnWelcomePage'), source.indexOf('!macro customPageAfterChangeDir'))
  assert.equal(cleanup.match(/\$\{NSD_CreateCheckBox\}/g)?.length, 3)
  assert.deepEqual(cleanup.match(/\$\{NSD_Check\} \$\w+/g), ['${NSD_Check} $ISCaches'])
  assert.match(cleanup, /Call un\.ISValidate[\s\S]*\$\{IfNot\} \$\{Silent\}\s+\$\{AndIfNot\} \$\{isUpdated\}[\s\S]*ExecWait/)
  assert.match(source, /!macro preInit\s+!insertmacro ISRejectDeleteAll/)
  assert.match(source, /!macro customUnInit\s+!insertmacro ISRejectDeleteAll/)
  assert.doesNotMatch(cleanup, /RMDir|\bDelete\b/)
  // Verify the actual electron-builder hook order when the dependency changes.
  const template = await readFile(
    new URL('../../node_modules/app-builder-lib/templates/nsis/uninstaller.nsh', import.meta.url),
    'utf8',
  )
  assert.match(template, /call un\.checkAppRunning[\s\S]*!insertmacro customUnInstall\s[\s\S]*RMDir \/r \$INSTDIR/)
})
