// Exercise directory checks and the cleanup page in isolated NSIS hosts.
// No application payload, registry writes or file deletion instructions.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { join, dirname, relative } from 'node:path'
import { copyFile, mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { prepareLayout } from '../../desktop/installer/layout.cjs'

// Check the current build inventory without launching or modifying the installation.
async function verifyLayout(root) {
  const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const inventory = await readFile(join(root, 'release', version, 'ImageStride-layout.nsh'), 'utf8').catch(
    (error) => {
      if (error.code !== 'ENOENT') throw error
    },
  )
  if (!inventory) return
  const listed = new Map(
    [...inventory.matchAll(/StrCmp \$ISPath "([^"]+)" known(File|Directory)/g)].map((m) => [m[1], m[2]]),
  )
  assert.ok(listed.has('Uninstall ImageStride.exe'))
  const folder = join(root, 'release', version, 'win-unpacked')
  const items = await readdir(folder, { recursive: true, withFileTypes: true })
  for (const item of items) {
    const name = relative(folder, join(item.parentPath, item.name))
    // distribute.cjs adds this file only after NSIS compiled the inventory.
    if (name.replaceAll('\\', '/') === 'resources/ImageStride-inventory.json') continue
    assert.equal(listed.get(name), item.isFile() ? 'File' : 'Directory', version + ' 清单缺少 ' + name)
  }
  console.log(version + ' 安装目录清单核对通过，' + items.length + ' 项')
}

export async function verifyDirectoryGuard(root, compile, work, compileOnly) {
  if (!compileOnly) await verifyLayout(root)
  // Include APP_FILENAME in the path exactly as the real directory page
  // would. Its choice of suffix must not depend on the checkout folder.
  const sandbox = join(work, 'ImageStride 安装目录')
  // Use the production include path, including the patch version, in an isolated project.
  const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const layout = join(work, 'release', version, 'ImageStride-layout.nsh')
  const directory = join('desktop', 'installer', 'directory.nsh')
  await mkdir(dirname(layout), { recursive: true })
  await mkdir(join(work, dirname(directory)), { recursive: true })
  await copyFile(join(root, directory), join(work, directory))
  const app = [
    'ImageStride.exe',
    'Uninstall ImageStride.exe',
    'resources/app.asar',
    'resources/licenses/LICENSE',
  ]
  async function fixture(name, files) {
    const destination = join(sandbox, name)
    await mkdir(destination, { recursive: true })
    for (const file of files) {
      const target = join(destination, file)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, 'dummy')
    }
    return destination
  }
  await prepareLayout(await fixture('package', compileOnly ? app.slice(0, 3) : app), layout)
  if (!compileOnly) {
    await fixture('empty', [])
    await fixture('other', ['照片.nef'])
    await fixture('repo', ['.git/config'])
    await fixture('profile', ['library.sqlite3'])
    await fixture('existing', [
      ...app,
      'resources/model-selection.ini',
      'resources/model-locations.ini',
      'resources/elevate.exe',
      'resources/app-update.yml',
    ])
    await fixture('split', [...app.map(file => 'app/' + file), 'models/keep', 'diffusion/keep', 'engines/keep', 'cache/keep', 'projects/a.isproject'])
    await fixture('leftovers', ['models/keep', 'engines/keep', 'projects/a.isproject'])
    await fixture('flat-data', [...app, 'models/keep'])
    await fixture('detached', app)
    await fixture('extra', [...app, '原片.jpg'])
    await fixture('nested', [...app, 'resources/licenses/照片.jpg'])
    await fixture('broken', app.slice(1))
    await fixture('named-file', [...app.slice(0, 3), 'resources/licenses'])
    await fixture('aliased', app.slice(0, 3))
    await symlink(join(sandbox, 'empty'), join(sandbox, 'aliased', 'resources', 'licenses'), 'junction')
    await symlink(join(sandbox, 'empty'), join(sandbox, 'link'), 'junction')
  }
  const include = join(root, 'node_modules', 'app-builder-lib', 'templates', 'nsis', 'include')
  const harness = String.raw`Unicode true
Name "ImageStride 目录保护隔离测试"
OutFile "guard.exe"
RequestExecutionLevel user
AutoCloseWindow true
!define PROJECT_DIR "@work@"
!define VERSION "@version@"
!define APP_FILENAME "ImageStride"
!define APP_EXECUTABLE_FILENAME "ImageStride.exe"
!define UNINSTALL_FILENAME "Uninstall ImageStride.exe"
!include "@root@\desktop\installer\models.nsh"
!include MUI2.nsh
!include nsDialogs.nsh
!include FileFunc.nsh
!include "@includes@\StrContains.nsh"
Var PerUserInstallationFolder
Var perMachineInstallationFolder
Var installMode
!define MUI_CUSTOMFUNCTION_GUIINIT HideTest
!define MUI_PAGE_CUSTOMFUNCTION_SHOW TestPage
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"
!insertmacro customHeader
Function HideTest
  System::Call 'user32::SetWindowPos(p $HWNDPARENT,p 0,i -32000,i -32000,i 0,i 0,i 0x15)'
FunctionEnd
Function TestPage
  FileOpen $6 "$EXEDIR\location.log" w
  StrCpy $ISCandidate "$EXEDIR\ImageStride 安装目录\extra"
  StrCpy $PerUserInstallationFolder "$ISCandidate"
  Call ISValidate
  FileWriteUTF16LE $6 "$ISError$\r$\n"
  StrCpy $PerUserInstallationFolder ""
  #{NSD_GetText} $mui.DirectoryPage.Text $1
  FileWriteUTF16LE $6 "$1$\r$\n"
  GetDlgItem $1 $HWNDPARENT 1
  #{NSD_SetText} $mui.DirectoryPage.Directory "$EXEDIR\ImageStride 安装目录\repo"
  System::Call 'user32::IsWindowEnabled(p r1)i.r2'
  FileWriteUTF16LE $6 "repo=$2$\r$\n"
  #{NSD_SetText} $mui.DirectoryPage.Directory "$EXEDIR\ImageStride 安装目录\empty"
  System::Call 'user32::IsWindowEnabled(p r1)i.r2'
  FileWriteUTF16LE $6 "empty=$2$\r$\n"
  FileClose $6
  System::Call 'user32::PostMessageW(p $HWNDPARENT,i 0x111,p 1,p 0)'
FunctionEnd
Function .onInit
  #{GetParameters} $0
  StrCpy $LANGUAGE 2052
  #{If} $0 == "en"
    StrCpy $LANGUAGE 1033
    StrCpy $0 ""
  #{EndIf}
  StrCpy $0 $0 "" 3
  StrCpy $installMode "CurrentUser"
  StrCpy $INSTDIR "$EXEDIR\ImageStride 安装目录\$0"
  #{If} $0 == ""
    StrCpy $INSTDIR "$EXEDIR\ImageStride 安装目录\empty"
  #{ElseIf} $0 == "reserved"
    StrCpy $INSTDIR "$APPDATA\ImageStride"
  #{ElseIf} $0 == "reserved-nested"
    StrCpy $INSTDIR "$APPDATA\ImageStride\generated"
  #{ElseIf} $0 == "photos"
    StrCpy $INSTDIR "$PICTURES"
  #{ElseIf} $0 == "old-extra"
    StrCpy $PerUserInstallationFolder "$EXEDIR\ImageStride 安装目录\extra"
  #{ElseIf} $0 == "old"
    StrCpy $PerUserInstallationFolder "$EXEDIR\ImageStride 安装目录\existing"
  #{ElseIf} $0 == "all"
    StrCpy $installMode "all"
    StrCpy $perMachineInstallationFolder "$EXEDIR\ImageStride 安装目录\existing"
  #{ElseIf} $0 == "split"
  #{OrIf} $0 == "slot"
    StrCpy $PerUserInstallationFolder "$EXEDIR\ImageStride 安装目录\split\app"
    #{If} $0 == "slot"
      StrCpy $INSTDIR "$PerUserInstallationFolder"
    #{EndIf}
  #{ElseIf} $0 == "existing"
  #{OrIf} $0 == "flat-data"
  #{OrIf} $0 == "extra"
  #{OrIf} $0 == "nested"
  #{OrIf} $0 == "aliased"
  #{OrIf} $0 == "broken"
  #{OrIf} $0 == "named-file"
    StrCpy $PerUserInstallationFolder $INSTDIR
  #{EndIf}
  StrCpy $ISCandidate $INSTDIR
  Call ISValidate
  FileOpen $3 "$EXEDIR\guard.log" w
  FileWriteUTF16LE $3 "$0 / $ISRoot / $ISError"
  FileClose $3
FunctionEnd
Section
  FileOpen $3 "$EXEDIR\slot.log" w
  FileWriteUTF16LE $3 "$INSTDIR"
  FileClose $3
  SetErrorLevel 0
SectionEnd`
  const build = (name, text) => {
    const source = text
      .replaceAll('@root@', root)
      .replaceAll('@work@', work)
      .replaceAll('@version@', version)
      .replaceAll('@includes@', include)
      .replaceAll('#{', '$' + '{')
    return writeFile(join(work, name), '\uFEFF' + source).then(() => compile(name))
  }
  await build('guard.nsi', harness)
  if (!compileOnly) {
    for (const name of [
      'new',
      'empty',
      'existing',
      'split',
      'slot',
      'leftovers',
      'flat-data',
      'old',
      'all',
      'other',
      'repo',
      'profile',
      'reserved',
      'reserved-nested',
      'photos',
      'old-extra',
      'detached',
      'broken',
      'extra',
      'nested',
      'named-file',
      'link',
      'aliased',
    ]) {
      const result = spawnSync(join(work, 'guard.exe'), ['/S', name], {
        cwd: work,
        windowsHide: true,
        timeout: 8000,
      })
      if (result.error) throw result.error
      assert.equal(
        result.status,
        ['new', 'empty', 'existing', 'split', 'slot', 'leftovers', 'old', 'all'].includes(name) ? 0 : 32,
        '目录保护 ' + name + ' ' + (await readFile(join(work, 'guard.log'), 'utf16le')),
      )
      if (!result.status) assert.equal(await readFile(join(work, 'slot.log'), 'utf16le'),
        join(sandbox, name === 'slot' ? 'split' : name, 'app'))
    }
    assert.equal(
      await readFile(join(sandbox, 'nested', 'resources', 'licenses', '照片.jpg'), 'utf8'),
      'dummy',
    )
    execFileSync(join(work, 'guard.exe'), [], { cwd: work, windowsHide: true, timeout: 8000 })
    const page = await readFile(join(work, 'location.log'), 'utf16le')
    assert.match(page, /安装目录中还有其他文件或链接/)
    assert.match(page, /请使用默认目录/)
    assert.match(page, /repo=0\r\nempty=1/)

    execFileSync(join(work, 'guard.exe'), ['en'], { cwd: work, windowsHide: true, timeout: 8000 })
    const english = await readFile(join(work, 'location.log'), 'utf16le')
    assert.match(english, /Move extra files or links/)
    assert.match(english, /Use the default or an empty folder/)
    assert.match(english, /repo=0\r\nempty=1/)
  }

  // Use the real controls with an inert executable which only records the
  // cleanup request outside the fixture. No registry or deletion instructions.
  const cleanup = await fixture('cleanup', ['resources/app.asar'])
  const stub = String.raw`Unicode true
Name "ImageStride 清理参数测试"
OutFile "@cleanup@\ImageStride.exe"
SilentInstall silent
RequestExecutionLevel user
!include FileFunc.nsh
Section
  ReadEnvStr $0 IMAGESTRIDE_UNINSTALL
  #{GetParameters} $1
  FileOpen $2 "$EXEDIR\..\calls.txt" a
  FileSeek $2 0 END
  FileWrite $2 "$0 $1$\r$\n"
  FileClose $2
SectionEnd`
  await build('stub.nsi', stub.replaceAll('@cleanup@', cleanup))
  const pages = await readFile(join(root, 'desktop/installer/models.nsh'), 'utf8')
  const checks = String.raw`
    #{If} $testMode == "all"
      SendMessage $ISCaches #{BM_CLICK} 0 0
      SendMessage $ISAssets #{BM_CLICK} 0 0
      SendMessage $ISPersonal #{BM_CLICK} 0 0
    #{ElseIf} $testMode == "none"
      SendMessage $ISCaches #{BM_CLICK} 0 0
    #{EndIf}
    Call un.ISCleanupLeave
    Abort`.replaceAll('#{', '$' + '{')
  await writeFile(join(work, 'cleanup.nsh'), pages.replace('nsDialogs::Show', () => checks))
  const uninstall = String.raw`Unicode true
Name "ImageStride 卸载隔离测试"
OutFile "staging.exe"
SilentInstall silent
RequestExecutionLevel user
!define PROJECT_DIR "@work@"
!define VERSION "@version@"
!define APP_EXECUTABLE_FILENAME "ImageStride.exe"
!define BUILD_UNINSTALLER
!include "cleanup.nsh"
!include MUI2.nsh
!include FileFunc.nsh
Var PerUserInstallationFolder
Var perMachineInstallationFolder
Var testMode
!define isUpdated '$testMode == "update"'
!define isDeleteAppData '$testMode == "delete"'
!insertmacro customUnWelcomePage
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"
!insertmacro customHeader
Function un.onInit
  #{GetParameters} $testMode
  StrCpy $LANGUAGE 2052
  StrCpy $INSTDIR "@cleanup@"
  StrCpy $PerUserInstallationFolder "$INSTDIR"
  StrCpy $perMachineInstallationFolder ""
  #{If} $testMode == "all"
    StrCpy $LANGUAGE 1033
    StrCpy $PerUserInstallationFolder ""
    StrCpy $perMachineInstallationFolder "$INSTDIR"
  #{EndIf}
  !insertmacro customUnInit
FunctionEnd
Section
  WriteUninstaller "@cleanup@\Uninstall ImageStride.exe"
SectionEnd
Section "uninstall"
  SetAutoClose true
  !insertmacro customUnInstall
  FileOpen $1 "$INSTDIR\..\finished.txt" w
  FileWrite $1 "finished=$ISCleanup"
  FileClose $1
SectionEnd`
  await build('syntax.nsi', uninstall.replaceAll('@cleanup@', cleanup))
  if (!compileOnly) {
    const opts = { cwd: work, windowsHide: true, timeout: 15_000 }
    execFileSync(join(work, 'staging.exe'), [], opts)
    // NSIS expects the trailing _?= argument without quotes, even when
    // the path contains spaces. Wait for the actual process, not a temp copy.
    const exe = join(cleanup, 'Uninstall ImageStride.exe')
    const run = (...args) => spawnSync(exe, [...args, '_?=' + cleanup], {
      ...opts, argv0: '"' + exe + '"', windowsVerbatimArguments: true,
    })
    const calls = join(sandbox, 'calls.txt')
    const finished = join(sandbox, 'finished.txt')
    for (const [mode, flags] of [['user', '100'], ['all', '011'], ['none', '000'], ['update', ''], ['/S', '']]) {
      await writeFile(finished, 'pending')
      assert.equal(run(mode).status, 0, mode)
      assert.equal(await readFile(finished, 'utf8'), 'finished=' + flags, mode)
    }
    assert.equal(run('/S', '--delete-app-data').status, 32)
    const extra = join(cleanup, '原片.nef')
    await writeFile(extra, 'keep')
    assert.equal(run('/S').status, 32)
    assert.equal(await readFile(extra, 'utf8'), 'keep')
    assert.equal(
      await readFile(calls, 'utf8'),
      '2052 --imagestride-uninstall=100\r\n1033 --imagestride-uninstall=011\r\n',
    )
    console.log('安装目录保护、链接检查、卸载清理参数、静默和升级保护全部通过')
  }
}
