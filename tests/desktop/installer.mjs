// Compile an isolated NSIS host, never the application installer. The only
// destination is a newly created directory below .local, with no registry code.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { definition } from '../../desktop/models/manifest.cjs'
import { modelPlan } from '../../desktop/models/recommend.cjs'
import { verifyAgreementWizard } from './installer-agreement.mjs'
import { verifyDirectoryGuard } from './installer-directory.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const local = join(root, '.local')
// --compile-only uses electron-builder's pinned compiler on any supported
// host. It never executes a Windows binary or modifies the registry.
const compileOnly = process.argv[2] === '--compile-only'
if (!compileOnly) assert.equal(process.platform, 'win32', '模型安装页测试需要 Windows')
const tool = compileOnly
  ? await createRequire(import.meta.url)('app-builder-lib/out/toolsets/windows').getMakeNsisPath()
  : { path: process.argv[2] && resolve(process.argv[2]) }
assert.ok(tool.path && existsSync(tool.path), '请将 makensis.exe 的路径作为第一个参数')
await mkdir(local, { recursive: true })
assert.equal(relative(await realpath(root), await realpath(local)), '.local')
const work = await mkdtemp(join(local, 'model-wizard-'))
const opts = { cwd: work, windowsHide: true, timeout: 15_000 }
const compile = (name) =>
  execFileSync(tool.path, ['-WX', '-INPUTCHARSET', 'UTF8', '-V2', name], {
    ...opts,
    stdio: 'inherit',
    env: { ...process.env, NSISDIR: dirname(tool.path), ...tool.env },
  })
await verifyDirectoryGuard(root, compile, work, compileOnly)
await verifyAgreementWizard(root, compile, work, compileOnly)
const page = await readFile(join(root, 'desktop/installer/models.nsh'), 'utf8')
const modelPage = page.indexOf('Function ISModelPage')
assert.equal(page.slice(modelPage).match(/nsDialogs::Show/g)?.length, 1)
// The controls are real Win32 controls. Instead of waiting for a user, exercise
// the actual callback in the newly created dialog and proceed immediately.
const state = (label) => String.raw`
    #{NSD_GetState} $ISLight $1
    #{NSD_GetState} $ISStandard $2
    #{NSD_GetState} $ISSkip $3
    GetDlgItem $4 $HWNDPARENT 1
    System::Call 'user32::IsWindowEnabled(p r4)i.r5'
    FileWrite $6 "${label}=$ISModelChoice,$1,$2,$3,$5$\r$\n"`
const checkPath = (path) => String.raw`
    StrCpy $0 "${path}"
    StrCpy $1 "models"
    Call ISCheckPath
    FileWrite $6 "path=$9$\r$\n"`
const checks = String.raw`
    FileOpen $7 "$EXEDIR\labels.txt" w
    #{NSD_GetText} $ISLight $1
    FileWriteUTF16LE $7 "$1$\r$\n"
    #{NSD_GetText} $ISStandard $1
    FileWriteUTF16LE $7 "$1$\r$\n"
    #{NSD_GetText} $ISSkip $1
    FileWriteUTF16LE $7 "$1$\r$\n"
    FileWriteUTF16LE $7 "$(IS_LightTools)$\r$\n$\r$\n$(IS_StandardTools)$\r$\n"
    FileClose $7
    FileOpen $7 "$EXEDIR\paths.txt" w
    FileWriteUTF16LE $7 "$APPDATA\ImageStride$\r$\n$ISVisionPath$\r$\n$ISQwenPath"
    FileClose $7
    StrCpy $7 "$INSTDIR"
    FileOpen $6 "$EXEDIR\validation.txt" w
    ${checkPath('$ISVisionPath')}
    ${checkPath('$ISQwenPath')}
    ${checkPath('relative')}
    ${checkPath('C:\\')}
    ${checkPath('$INSTDIR\\weights')}
    ${checkPath('$EXEDIR\\ImageStride 安装目录\\link\\weights')}
    FileClose $6
    #{If} $testMode == "standard"
    #{OrIf} $testMode == "en"
      #{NSD_SetText} $ISVisionEdit "$EXEDIR\视觉 模型"
    #{EndIf}
    #{If} $testMode == "skip"
    #{OrIf} $testMode == "en"
      #{NSD_SetText} $ISQwenEdit "$EXEDIR\千问"
    #{EndIf}
    FileOpen $6 "$EXEDIR\choices.txt" w
    ${state('initial')}
    SendMessage $ISLight #{BM_CLICK} 0 0
    ${state('light')}
    SendMessage $ISStandard #{BM_CLICK} 0 0
    ${state('standard')}
    SendMessage $ISSkip #{BM_CLICK} 0 0
    ${state('skip')}
    #{If} $testMode == "standard"
      SendMessage $ISStandard #{BM_CLICK} 0 0
    #{ElseIf} $testMode != "skip"
      SendMessage $ISLight #{BM_CLICK} 0 0
    #{EndIf}
    ${state('final')}
    FileClose $6
    Abort`.replaceAll('#{', '$' + '{')
assert.doesNotMatch(page, /GlobalMemoryStatusEx|IS_STANDARD_MEMORY|Recommended|推荐/)
await writeFile(
  join(work, 'page.nsh'),
  page.slice(0, modelPage) + page.slice(modelPage).replace('nsDialogs::Show', () => checks),
)
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const harness = String.raw`Unicode true
Name "ImageStride 模型选择测试"
OutFile "wizard.exe"
RequestExecutionLevel user
AutoCloseWindow true
!define IS_LAYOUT "${join('release', version, 'ImageStride-layout.nsh')}"
!include "page.nsh"
!include MUI2.nsh
!include FileFunc.nsh
!define isUpdated '$testMode == "update"'
Var testMode
Var PerUserInstallationFolder
Var perMachineInstallationFolder
!define MUI_CUSTOMFUNCTION_GUIINIT HideTest
!insertmacro customPageAfterChangeDir
!insertmacro ISLoadLayout
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  #{GetParameters} $testMode
  StrCpy $LANGUAGE 2052
  #{If} $testMode == "en"
    StrCpy $LANGUAGE 1033
  #{EndIf}
  StrCpy $INSTDIR "$EXEDIR\fixture"
  ; Re-entering the page after Back restores only a user's previous selection.
  #{If} $testMode == "restore"
    StrCpy $ISModelChoice "standard"
  #{EndIf}
  #{If} $testMode == "existing"
    StrCpy $PerUserInstallationFolder "$INSTDIR"
  #{ElseIf} $testMode == "existing-system"
    StrCpy $perMachineInstallationFolder "$INSTDIR"
  #{EndIf}
FunctionEnd

Function HideTest
  System::Call 'user32::SetWindowPos(p $HWNDPARENT,p 0,i -32000,i -32000,i 0,i 0,i 0x15)'
FunctionEnd

Section
  CreateDirectory "$INSTDIR\resources"
  !insertmacro customInstall
SectionEnd`.replaceAll('#{', '$' + '{')
await writeFile(join(work, 'test.nsi'), '\uFEFF' + harness)
compile('test.nsi')
if (compileOnly) {
  console.log('中英文模型页、许可、完成页、安装与卸载目录保护均已通过隔离编译，未执行安装程序。')
  process.exit(0)
}
const run = (args) => execFileSync(join(work, 'wizard.exe'), args, opts)
const marker = join(work, 'fixture', 'resources', 'model-selection.ini')
const locations = join(work, 'fixture', 'resources', 'model-locations.ini')
const choices = join(work, 'choices.txt')
const modes = ['/S', 'update', 'existing', 'existing-system']
for (const mode of modes) {
  run([mode])
  assert.ok(!existsSync(choices), mode)
  assert.ok(!existsSync(marker) && !existsSync(locations), mode)
}
const states = {
  light: 'light,1,0,0,1',
  standard: 'standard,0,1,0,1',
  skip: 'skip,0,0,1,1',
}
for (const mode of ['light', 'standard', 'skip', 'en', 'restore']) {
  run([mode])
  const labels = (await readFile(join(work, 'labels.txt'), 'utf16le')).trim().split('\r\n')
  const names =
    mode === 'en'
      ? ['Lightweight models', 'High-detail models', 'Skip for now']
      : ['轻量模型', '精细模型', '暂不下载']
  for (const [index, name] of names.entries()) assert.ok(labels[index].startsWith(name), name)
  for (const [i, tier] of ['light', 'standard'].entries()) {
    const plan = modelPlan(tier)
    const list = labels.slice(3).join('\r\n').split('\r\n\r\n')[i]
    assert.ok(labels[i].includes((plan.bytes / 1024 ** 2).toFixed(1) + ' MiB'))
    const [title, ...rows] = list.split('\r\n')
    assert.equal(title, names[i])
    assert.equal(rows.length, plan.ids.length)
    for (const id of plan.ids) {
      const model = id === 'smooth' ? 'U-Net' : definition(id).model
      assert.ok(list.includes(model), model)
    }
  }
  assert.ok(labels[2].includes('0 MiB'))
  const choice = mode in states ? mode : 'light'
  const expected = [
    'initial=' + (mode === 'restore' ? states.standard : ',0,0,0,0'),
    'light=' + states.light,
    'standard=' + states.standard,
    'skip=' + states.skip,
    'final=' + states[choice],
  ]
  assert.deepEqual((await readFile(choices, 'utf8')).trim().split('\r\n'), expected)
  const [profile, vision, qwen] = (await readFile(join(work, 'paths.txt'), 'utf16le')).split('\r\n')
  assert.equal(vision, join(work, 'fixture', 'models'))
  assert.equal(qwen, join(work, 'fixture', 'diffusion'))
  assert.equal(await readFile(join(work, 'validation.txt'), 'utf8'), 'path=\r\n' + 'path=invalid\r\n'.repeat(5))
  const models = mode === 'standard' || mode === 'en' ? join(work, '视觉 模型') : ''
  const diffusion = mode === 'skip' || mode === 'en' ? join(work, '千问') : ''
  if (models || diffusion) {
    assert.equal(
      await readFile(locations, 'utf16le'),
      `\uFEFF[models]\r\nprofile=${profile}\r\nmodels=${models}\r\ndiffusion=${diffusion}\r\n`,
    )
  } else assert.ok(!existsSync(locations))
  const saved = await readFile(marker, 'utf8')
  assert.match(saved, new RegExp('^\\[models\\]\\r\\nbatch=\\d{18}\\r\\nchoice=' + choice + '\\r\\n$'))
}
for (const mode of modes) {
  await writeFile(locations, 'stale', 'utf16le')
  await writeFile(marker, '[models]\r\nbatch=134427141514563879\r\nids=face,matte\r\n')
  run([mode])
  assert.ok(!existsSync(marker) && !existsSync(locations), mode + ' 升级后不能保留旧选择')
}
console.log('模型向导中英文、无预选、三项互斥和大小、返回恢复、首次安装、静默及升级测试全部通过', work)
