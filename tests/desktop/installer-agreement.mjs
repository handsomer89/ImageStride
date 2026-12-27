// Compile the native license and finish pages without installing an app,
// writing the registry, opening the read-again link or launching ImageStride.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { execFileSync } from 'node:child_process'
import { termsAt } from '../../desktop/agreement.cjs'
import { prepareAgreement } from '../../desktop/installer/agreement.cjs'

export async function verifyAgreementWizard(root, compiler, work) {
  const terms = termsAt(root)
  const combined = join(work, 'terms.txt')
  await prepareAgreement(root, combined)
  const text = (await readFile(combined, 'utf8')).replaceAll('\r\n', '\n')
  assert.ok(text.startsWith('\uFEFF' + terms.agreement) && text.endsWith(terms.license))
  assert.ok(text.includes('软件许可证 / LICENSE · CC BY-NC-SA 4.0'))
  await writeFile(join(work, 'real-pages.nsh'), await readFile(join(root, 'desktop/installer/models.nsh')))
  const script = String.raw`Unicode true
Name "ImageStride 协议页隔离验证"
OutFile "agreement.exe"
RequestExecutionLevel user
!include "real-pages.nsh"
!include MUI2.nsh
!include nsDialogs.nsh
!define MUI_CUSTOMFUNCTION_GUIINIT HideTest
!define MUI_PAGE_CUSTOMFUNCTION_SHOW ReadTerms
!insertmacro MUI_PAGE_LICENSE "terms.txt"
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION "NoLaunch"
!define MUI_PAGE_CUSTOMFUNCTION_SHOW FinishScreen
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_LANGUAGE "SimpChinese"

Function .onInit
  StrCpy $INSTDIR "$EXEDIR\fixture"
FunctionEnd
Function HideTest
  System::Call 'user32::SetWindowPos(p $HWNDPARENT,p 0,i -32000,i -32000,i 0,i 0,i 0x15)'
FunctionEnd
Function NoLaunch
FunctionEnd
Function ReadTerms
  FileOpen $6 "$EXEDIR\agreement.log" w
  #{NSD_GetText} $mui.LicensePage.LicenseText $1
  StrCpy $2 $1 18
  FileWriteUTF16LE $6 "$2$\r$\n"
  SendMessage $mui.LicensePage.LicenseText #{WM_GETTEXTLENGTH} 0 0 $2
  FileWriteUTF16LE $6 "length=$2$\r$\n"
  FindWindow $0 "Button" "我已阅读并同意《用户协议》和《软件许可证》" $mui.LicensePage
  GetDlgItem $1 $HWNDPARENT 1
  System::Call 'user32::IsWindowEnabled(p r1)i.r2'
  FileWriteUTF16LE $6 "initial=$2$\r$\n"
  SendMessage $0 #{BM_CLICK} 0 0
  System::Call 'user32::IsWindowEnabled(p r1)i.r2'
  FileWriteUTF16LE $6 "clicked=$2$\r$\n"
  FileClose $6
  System::Call 'user32::PostMessageW(p $HWNDPARENT,i 0x111,p 1,p 0)'
FunctionEnd
Function FinishScreen
  FileOpen $6 "$EXEDIR\finish.log" w
  #{NSD_GetText} $mui.FinishPage.Link $1
  FileWriteUTF16LE $6 "$1$\r$\n"
  #{NSD_GetText} $mui.FinishPage.Text $2
  FileWriteUTF16LE $6 "$2$\r$\n"
  FileClose $6
  System::Call 'user32::PostMessageW(p $HWNDPARENT,i 0x111,p 1,p 0)'
FunctionEnd
Section
  FileOpen $6 "$EXEDIR\installed.log" w
  FileWrite $6 "only a fixture"
  FileClose $6
SectionEnd`.replaceAll('#{', '$' + '{')
  await writeFile(join(work, 'agreement.nsi'), '\uFEFF' + script)
  const options = { cwd: work, windowsHide: true, timeout: 15_000 }
  execFileSync(compiler, ['/WX', '/INPUTCHARSET', 'UTF8', '/V2', 'agreement.nsi'], {
    ...options,
    env: { ...process.env, NSISDIR: dirname(compiler) },
  })
  const run = (args) => execFileSync(join(work, 'agreement.exe'), args, options)
  const license = join(work, 'agreement.log')
  const finish = join(work, 'finish.log')
  run(['/S'])
  assert.ok(existsSync(join(work, 'installed.log')))
  assert.ok(!existsSync(license) && !existsSync(finish))
  run([])
  const log = await readFile(license, 'utf16le')
  assert.ok(log.startsWith(terms.agreement.split('\n')[0]), '协议页必须显示中文原文')
  assert.ok(Number(log.match(/length=(\d+)/)?.[1]) >= terms.agreement.length + terms.license.length)
  assert.match(log, /initial=0\r\nclicked=1/)
  const screen = await readFile(finish, 'utf16le')
  assert.match(screen, /再次阅读用户协议和软件许可证/)
  assert.match(screen, /确认前不会打开项目或下载模型/)
  console.log('安装器原生中文协议、勾选后可继续、完成页链接、静默模式全部通过')
}
