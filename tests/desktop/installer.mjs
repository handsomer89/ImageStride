// Compile an isolated NSIS host, never the application installer. The only
// destination is a newly created directory below .local, with no registry code.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyAgreementWizard } from './installer-agreement.mjs'
import { verifyDirectoryGuard } from './installer-directory.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const local = join(root, '.local')
const compiler = process.argv[2] && resolve(process.argv[2])
assert.equal(process.platform, 'win32', '模型安装页测试需要 Windows')
assert.ok(compiler && existsSync(compiler), '请将 makensis.exe 的路径作为第一个参数')
await mkdir(local, { recursive: true })
assert.equal(relative(await realpath(root), await realpath(local)), '.local')
const work = await mkdtemp(join(local, 'model-wizard-'))
await verifyDirectoryGuard(root, compiler, work)
const page = await readFile(join(root, 'desktop/installer/models.nsh'), 'utf8')
assert.equal(page.match(/nsDialogs::Show/g)?.length, 1)
// The controls are real Win32 controls. Instead of waiting for a user, exercise
// the actual callback in the newly created dialog and proceed immediately.
const checks = String.raw`
    FileOpen $6 "$EXEDIR\choices.txt" w
    FileWrite $6 "empty=$ISModelIds$\r$\n"
    #{NSD_Check} $ISSamControl
    Push $ISSamControl
    Call ISModelChanged
    FileWrite $6 "sam=$ISModelIds,$2,$3.$4$\r$\n"
    #{NSD_Uncheck} $ISSamControl
    Push $ISSamControl
    Call ISModelChanged
    FileWrite $6 "sam-clear=$ISModelIds$\r$\n"
    #{NSD_Check} $ISYunetControl
    Push $ISYunetControl
    Call ISModelChanged
    FileWrite $6 "group=$ISModelIds$\r$\n"
    #{NSD_Uncheck} $ISFaceControl
    Push $ISFaceControl
    Call ISModelChanged
    #{NSD_Check} $ISSfaceControl
    Push $ISSfaceControl
    Call ISModelChanged
    FileWrite $6 "sface=$ISModelIds$\r$\n"
    #{NSD_Check} $ISAbpnControl
    Push $ISAbpnControl
    Call ISModelChanged
    #{NSD_Uncheck} $ISFaceControl
    Push $ISFaceControl
    Call ISModelChanged
    FileWrite $6 "clear=$ISModelIds$\r$\n"
    #{NSD_Check} $ISSmoothControl
    Push $ISSmoothControl
    Call ISModelChanged
    FileWrite $6 "smooth=$ISModelIds$\r$\n"
    #{NSD_Uncheck} $ISFaceControl
    Push $ISFaceControl
    Call ISModelChanged
    #{NSD_CB_SetSelectionIndex} $ISPoseControl 1
    Push $ISPoseControl
    Call ISModelChanged
    FileWrite $6 "lite=$ISModelIds$\r$\n"
    #{NSD_Check} $ISSegmentControl
    #{NSD_Check} $ISMatteControl
    #{NSD_Check} $ISAbpnControl
    Push $ISAbpnControl
    Call ISModelChanged
    FileWrite $6 "repair=$ISModelIds$\r$\n"
    #{NSD_Check} $ISSmoothControl
    #{NSD_Check} $ISYunetControl
    #{NSD_Check} $ISSfaceControl
    #{NSD_Check} $ISDenoiseControl
    #{NSD_Check} $ISSamControl
    #{NSD_Check} $ISDepthControl
    #{NSD_Check} $ISDetailControl
    #{NSD_CB_SetSelectionIndex} $ISPoseControl 2
    Push $ISPoseControl
    Call ISModelChanged
    FileWrite $6 "all=$ISModelIds$\r$\n"
    FileClose $6
    Abort`.replaceAll('#{', '$' + '{')
await writeFile(
  join(work, 'page.nsh'),
  page.replace('nsDialogs::Show', () => checks),
)
const harness = String.raw`Unicode true
Name "ImageStride 模型选择测试"
OutFile "wizard.exe"
RequestExecutionLevel user
AutoCloseWindow true
!include "page.nsh"
!include MUI2.nsh
!include FileFunc.nsh
!define isUpdated '$testMode == "update"'
Var testMode
Var PerUserInstallationFolder
Var perMachineInstallationFolder
!define MUI_CUSTOMFUNCTION_GUIINIT HideTest
!insertmacro customPageAfterChangeDir
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Function .onInit
  #{GetParameters} $testMode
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
const opts = { cwd: work, windowsHide: true, timeout: 15_000 }
execFileSync(compiler, ['/WX', '/V2', 'test.nsi'], {
  ...opts,
  encoding: 'utf8',
  env: { ...process.env, NSISDIR: dirname(compiler) },
})
const run = (args) => execFileSync(join(work, 'wizard.exe'), args, opts)
const marker = join(work, 'fixture', 'resources', 'model-selection.ini')
const choices = join(work, 'choices.txt')
for (const mode of ['/S', 'update', 'existing', 'existing-system']) {
  run([mode])
  assert.ok(!existsSync(choices), mode)
  assert.ok(!existsSync(marker), mode)
}
run([])
const expected =
  'face,pose-heavy,yunet,segment,matte,abpn,smooth,detail,sface,depth-full,drunet,sam-encoder,sam-decoder'
assert.deepEqual((await readFile(choices, 'utf8')).trim().split('\r\n'), [
  'empty=',
  'sam=sam-encoder,sam-decoder,2,147.4',
  'sam-clear=',
  'group=face,yunet',
  'sface=face,sface',
  'clear=',
  'smooth=face,smooth',
  'lite=pose-lite',
  'repair=face,pose-lite,segment,matte,abpn',
  'all=' + expected,
])
const saved = await readFile(marker, 'utf8')
assert.match(saved, new RegExp('^\\[models\\]\\r\\nbatch=\\d{18}\\r\\nids=' + expected + '\\r\\n$'))
run(['/S'])
assert.ok(!existsSync(marker), '静默升级后不能保留旧选择')
console.log('模型向导默认值、依赖、姿态切换、首次安装、静默及升级测试全部通过', work)
await verifyAgreementWizard(root, compiler, work)
