// Compile an isolated NSIS host, never the application installer. The only
// destination is a newly created directory below .local, with no registry code.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { recommendedModels, standardMemory } from '../../desktop/models/recommend.cjs'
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
assert.equal(page.match(/nsDialogs::Show/g)?.length, 1)
// The controls are real Win32 controls. Instead of waiting for a user, exercise
// the actual callback in the newly created dialog and proceed immediately.
const checks = String.raw`
    FileOpen $7 "$EXEDIR\labels.txt" w
    #{NSD_GetText} $ISRecommend $1
    FileWriteUTF16LE $7 "$1$\r$\n"
    #{NSD_GetText} $ISSkip $1
    FileWriteUTF16LE $7 "$1$\r$\n"
    FileClose $7
    FileOpen $6 "$EXEDIR\choices.txt" w
    #{NSD_GetState} $ISRecommend $1
    #{NSD_GetState} $ISSkip $2
    FileWrite $6 "initial=$ISModelChoice,$1,$2$\r$\n"
    SendMessage $ISSkip #{BM_CLICK} 0 0
    #{NSD_GetState} $ISRecommend $1
    #{NSD_GetState} $ISSkip $2
    FileWrite $6 "skip=$ISModelChoice,$1,$2$\r$\n"
    #{If} $testMode != "skip"
      SendMessage $ISRecommend #{BM_CLICK} 0 0
      #{NSD_GetState} $ISRecommend $1
      #{NSD_GetState} $ISSkip $2
      FileWrite $6 "again=$ISModelChoice,$1,$2$\r$\n"
    #{EndIf}
    FileClose $6
    Abort`.replaceAll('#{', '$' + '{')
// Exercise both sides of the 64-bit threshold as well as actual system
// memory. Only this isolated copy receives the two synthetic values.
const comparison = '${If} $0 L>= ${IS_STANDARD_MEMORY}'
assert.ok(page.includes(comparison))
const inject = String.raw`
    #{If} $testMode == "light"
      StrCpy $0 "${standardMemory - 1}"
    #{ElseIf} $testMode == "standard"
      StrCpy $0 "${standardMemory}"
    #{EndIf}
    ${comparison}`.replaceAll('#{', '$' + '{')
await writeFile(
  join(work, 'page.nsh'),
  page.replace(comparison, () => inject).replace('nsDialogs::Show', () => checks),
)
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const harness = String.raw`Unicode true
Name "ImageStride 模型选择测试"
OutFile "wizard.exe"
RequestExecutionLevel user
AutoCloseWindow true
!define IS_LAYOUT "release/${version}/ImageStride-layout.nsh"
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
const choices = join(work, 'choices.txt')
const modes = ['/S', 'update', 'existing', 'existing-system']
for (const mode of modes) {
  run([mode])
  assert.ok(!existsSync(choices), mode)
  assert.ok(!existsSync(marker), mode)
}
for (const mode of ['', 'en', 'light', 'standard', 'skip']) {
  const plan = recommendedModels(
    mode === 'light' ? standardMemory - 1 : mode === 'standard' ? standardMemory : undefined,
  )
  run(mode ? [mode] : [])
  const labels = await readFile(join(work, 'labels.txt'), 'utf16le')
  assert.match(labels, mode === 'en' ? /Recommended .*\r\nSkip for now/ : /推荐 .*\r\n暂不下载/)
  assert.ok(labels.includes((plan.bytes / 1024 ** 2).toFixed(1) + ' MiB'))
  const expected = ['initial=' + plan.tier + ',1,0', 'skip=skip,0,1']
  if (mode !== 'skip') expected.push('again=' + plan.tier + ',1,0')
  assert.deepEqual((await readFile(choices, 'utf8')).trim().split('\r\n'), expected)
  const saved = await readFile(marker, 'utf8')
  const choice = mode === 'skip' ? 'skip' : plan.tier
  assert.match(saved, new RegExp('^\\[models\\]\\r\\nbatch=\\d{18}\\r\\nchoice=' + choice + '\\r\\n$'))
}
for (const mode of modes) {
  await writeFile(marker, '[models]\r\nbatch=134427141514563879\r\nids=face,matte\r\n')
  run([mode])
  assert.ok(!existsSync(marker), mode + ' 升级后不能保留旧选择')
}
console.log('模型向导中英文、硬件推荐和大小、暂不下载、首次安装、静默及升级测试全部通过', work)
