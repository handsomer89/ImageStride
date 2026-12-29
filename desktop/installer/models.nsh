; The installer only records explicit choices. The desktop model manager owns
; the manifest, destination, download policy and checksum verification.

; NSIS chooses LangString values using its existing $LANGUAGE.
; Keep the same LCIDs and order as electron-builder's zh_CN / en_US.
!macro ISLabel Key Chinese English
  LangString IS_${Key} 2052 "${Chinese}"
  LangString IS_${Key} 1033 "${English}"
!macroend

!insertmacro ISLabel CloseApp "请先关闭 ImageStride 再重试。" "Close ImageStride before trying again."
!insertmacro ISLabel ExtraFiles "安装目录中还有其他文件或链接。请先将它们移到安装目录外，再继续。" "Move extra files or links out of the installation folder before continuing."
!insertmacro ISLabel Unreadable "无法确认安装目录内容，请检查访问权限后重试。" "Cannot check the installation folder. Check access permissions and try again."
!insertmacro ISLabel Protected "请使用独立的应用目录。不能选择磁盘根目录、个人图库或 ImageStride 用户数据目录。" "Use a dedicated app folder. Avoid drive roots, personal libraries and the ImageStride data folder."
!insertmacro ISLabel Unsafe "无法安全使用这个目录。请改选专用的空目录。" "This folder is unsafe. Choose an empty folder for ImageStride."
!insertmacro ISLabel NotEmpty "目录已有其他内容。请改用默认目录或专用的空目录，避免升级或卸载时丢失文件。" "This folder contains other files. Use the default or an empty folder to avoid data loss during updates or removal."

!insertmacro ISLabel DeleteAll "请使用卸载向导选择清理内容。不能删除整个用户数据目录。" "Choose what to remove in the uninstaller. The entire data folder cannot be deleted."

!ifdef BUILD_UNINSTALLER
  !insertmacro ISLabel Cleanup "卸载 ImageStride" "Uninstall ImageStride"
  !insertmacro ISLabel CleanupPrompt "选择同时清理的本机数据。原片和导出的照片将保留。" "Choose local data to remove. Original and exported photos will be kept."
  !insertmacro ISLabel Caches "清除临时文件、缓存和日志" "Clear temporary files, caches and logs"
  !insertmacro ISLabel Assets "删除 AI 模型和运行库" "Delete AI models and runtimes"
  !insertmacro ISLabel AssetsNote "仅删除 ImageStride 管理的文件，保留外部共享模型。" "Only files managed by ImageStride will be removed. Shared models will be kept."
  !insertmacro ISLabel Personal "删除本地项目和个人数据" "Delete local projects and personal data"
  !insertmacro ISLabel PersonalNote "包括旧库和个人预设。保留独立项目文件，删除前会再次确认。" "Includes legacy projects and presets. Separate project files are kept. Confirmation required."
  !insertmacro ISLabel Cleaning "正在检查并清理所选文件…" "Checking and removing selected files…"
  !insertmacro ISLabel CleanupFailed "部分数据可能未清理。将继续卸载 ImageStride。" "Some data may remain. ImageStride will still be uninstalled."
!else
  !insertmacro ISLabel Directory "请使用默认目录，或选择一个专用空目录。已有安装可原位升级。程序安装在 app 子目录。" "Use the default or an empty folder, or upgrade in place. Program files go in the app subfolder."
  !insertmacro ISLabel Accept "我已阅读并同意《用户协议》和《软件许可证》" "I have read and accept the User Agreement and Software License."
  !insertmacro ISLabel Terms "请阅读 ImageStride 用户协议和 CC BY-NC-SA 4.0 软件许可证。可用滚轮或翻页键查看全文。" "Read the ImageStride User Agreement and CC BY-NC-SA 4.0 license. Scroll or press Page Down to read all terms."
  !insertmacro ISLabel Consent "同意条款后方可继续安装。如不同意，请点击「取消」退出。" "Accept the terms to continue or click Cancel to exit."
  !insertmacro ISLabel Finish "安装完成。首次启动时，请再次确认协议。确认前不会打开项目或下载模型。" "Setup is complete. Confirm the terms at first launch before opening projects or downloading models."
  !insertmacro ISLabel ReadAgain "再次阅读用户协议和软件许可证" "Review the agreement and license"
  !insertmacro ISLabel Models "选择本地 AI 模型" "Choose local AI models"
  !insertmacro ISLabel When "首次打开软件时需先接受协议，再确认下载。安装时不联网下载模型。" "To get models, accept the terms and confirm the download at first launch."
  !insertmacro ISLabel Skip "暂不下载    0 MiB    仅安装软件" "Skip for now    0 MiB    Install the app only"
  !insertmacro ISLabel Later "可在「设置 → 高级设置 → 模型与算法」自选或导入。" "Add models later in Settings → Advanced settings → Models && Algorithms."
  !insertmacro ISLabel Details "查看明细" "Details"
  !insertmacro ISLabel Vision "视觉模型位置" "Vision models"
  !insertmacro ISLabel Qwen "千问生成模型位置" "Qwen generation models"
  !insertmacro ISLabel Browse "浏览…" "Browse…"
  !insertmacro ISLabel BadPath "请为两类模型选择独立的本地目录，避开磁盘根目录、链接和软件安装目录。" "Choose separate local folders for both model types. Avoid drive roots, links and the app folder."
  !insertmacro ISLabel PageFailed "无法显示模型选择页，请重新启动安装程序。" "Could not display the model choices. Restart setup."
  !insertmacro ISLabel SaveFailed "未能保存选择。安装后可在「设置 → 常用模型」选择模型。" "Could not save your choice. After setup, choose models in Settings → AI models."
!endif

; electron-builder supplies MUI_PAGE_LICENSE and MUI_PAGE_FINISH. Customize
; those pages without replacing StartApp, silent setup or update handling.
!ifndef BUILD_UNINSTALLER
  !define MUI_DIRECTORYPAGE_TEXT_TOP "$(IS_Directory)"
  !define MUI_LICENSEPAGE_CHECKBOX
  !define MUI_LICENSEPAGE_CHECKBOX_TEXT "$(IS_Accept)"
  !define MUI_LICENSEPAGE_TEXT_TOP "$(IS_Terms)"
  !define MUI_LICENSEPAGE_TEXT_BOTTOM "$(IS_Consent)"
  !define MUI_FINISHPAGE_TEXT "$(IS_Finish)"
  !define MUI_FINISHPAGE_LINK "$(IS_ReadAgain)"
  !define MUI_FINISHPAGE_LINK_LOCATION "$INSTDIR\resources\licenses\ImageStride-terms.txt"
!endif

; This hook runs before electron-builder's install section. Both the setup
; and uninstaller embed the layout built from the packaged Windows app.
!macro ISLoadLayout
  !ifndef IS_LAYOUT_LOADED
    !ifndef IS_LAYOUT
      !define IS_LAYOUT "${PROJECT_DIR}\release\${VERSION}\ImageStride-layout.nsh"
    !endif
    !include "${IS_LAYOUT}"
    !define IS_LAYOUT_LOADED
  !endif
!macroend

!macro customHeader
  !insertmacro ISLoadLayout
  !include "${PROJECT_DIR}\desktop\installer\directory.nsh"
!macroend

; electron-builder accepts --delete-app-data even with
; deleteAppDataOnUninstall=false. Block both direct and forwarded calls.
!macro ISRejectDeleteAll
  ${GetParameters} $R0
  ${GetOptions} $R0 "--delete-app-data" $R1
  ${IfNot} ${Errors}
  ${OrIf} ${isDeleteAppData}
    MessageBox MB_OK|MB_ICONSTOP "$(IS_DeleteAll)" /SD IDOK
    SetErrorLevel 32
    Quit
  ${EndIf}
  ClearErrors
!macroend

!macro preInit
  !insertmacro ISRejectDeleteAll
!macroend

!macro customUnInit
  !insertmacro ISRejectDeleteAll
!macroend

; Replace the welcome page. The post-uninstall page hook would run too late.
!macro customUnWelcomePage
  !include nsDialogs.nsh
  Var ISCaches
  Var ISAssets
  Var ISPersonal
  Var ISCleanup
  UninstPage custom un.ISCleanupPage un.ISCleanupLeave

  Function un.ISCleanupPage
    ${If} ${Silent}
    ${OrIf} ${isUpdated}
      Abort
    ${EndIf}
    !insertmacro MUI_HEADER_TEXT "$(IS_Cleanup)" "$(IS_CleanupPrompt)"
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      SetErrorLevel 1
      Quit
    ${EndIf}
    ${NSD_CreateCheckBox} 4u 8u 290u 14u "$(IS_Caches)"
    Pop $ISCaches
    ${NSD_Check} $ISCaches
    ${NSD_CreateCheckBox} 4u 39u 290u 14u "$(IS_Assets)"
    Pop $ISAssets
    ${NSD_CreateLabel} 16u 55u 278u 23u "$(IS_AssetsNote)"
    Pop $0
    ${NSD_CreateCheckBox} 4u 85u 290u 14u "$(IS_Personal)"
    Pop $ISPersonal
    ${NSD_CreateLabel} 16u 101u 278u 25u "$(IS_PersonalNote)"
    Pop $0
    ; The following install-mode page is normally skipped automatically.
    GetDlgItem $0 $HWNDPARENT 1
    ${NSD_SetText} $0 "$(^UninstallBtn)"
    nsDialogs::Show
  FunctionEnd

  Function un.ISCleanupLeave
    ${NSD_GetState} $ISCaches $0
    ${NSD_GetState} $ISAssets $1
    ${NSD_GetState} $ISPersonal $2
    StrCpy $ISCleanup "$0$1$2"
  FunctionEnd
!macroend

!macro customUnInstall
  StrCpy $ISCandidate "$INSTDIR"
  Call un.ISValidate
  !insertmacro ISRequireSafeDirectory
  ${IfNot} ${Silent}
  ${AndIfNot} ${isUpdated}
  ${AndIf} $ISCleanup != ""
  ${AndIf} $ISCleanup != "000"
    ; Run only the registered application. It owns the managed-file list
    ; and asks for a second confirmation before removing personal data.
    StrCpy $3 1
    ${If} $INSTDIR == $PerUserInstallationFolder
    ${OrIf} $INSTDIR == $perMachineInstallationFolder
      System::Call 'kernel32::SetEnvironmentVariableW(w "IMAGESTRIDE_UNINSTALL", w "$LANGUAGE") i.r4'
      ${If} $4 != 0
        DetailPrint "$(IS_Cleaning)"
        SetDetailsPrint none
        ClearErrors
        ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --imagestride-uninstall=$ISCleanup' $3
        ${If} ${Errors}
          StrCpy $3 1
        ${EndIf}
        SetDetailsPrint lastused
        System::Call 'kernel32::SetEnvironmentVariableW(w "IMAGESTRIDE_UNINSTALL", p 0)'
      ${EndIf}
    ${EndIf}
    ${If} $3 != 0
      MessageBox MB_OK|MB_ICONINFORMATION "$(IS_CleanupFailed)"
    ${EndIf}
    ; The app may have run for a while. Revalidate before recursive removal.
    Call un.ISValidate
    !insertmacro ISRequireSafeDirectory
  ${EndIf}
!macroend

!macro customPageAfterChangeDir
  !include nsDialogs.nsh
  !insertmacro ISLoadLayout
  !insertmacro ISLabel Light "轻量模型    ${IS_LIGHT_COUNT} 项 · 共 ${IS_LIGHT_SIZE}    适合预览和批量处理" "Lightweight models    ${IS_LIGHT_COUNT} models · ${IS_LIGHT_SIZE}    Batch previews"
  !insertmacro ISLabel Standard "精细模型    ${IS_STANDARD_COUNT} 项 · 共 ${IS_STANDARD_SIZE}    适合精修，含降噪和匀肤" "High-detail models    ${IS_STANDARD_COUNT} models · ${IS_STANDARD_SIZE}    Retouching"
  !insertmacro ISLabel LightTools "轻量模型$\r$\n${IS_LIGHT_MODELS_ZH}" "Lightweight models$\r$\n${IS_LIGHT_MODELS_EN}"
  !insertmacro ISLabel StandardTools "精细模型$\r$\n${IS_STANDARD_MODELS_ZH}" "High-detail models$\r$\n${IS_STANDARD_MODELS_EN}"
  Var ISLight
  Var ISStandard
  Var ISSkip
  Var ISModelChoice
  Var ISModelFont
  Var ISUserData
  Var ISDefaultRoot
  Var ISVisionPath
  Var ISQwenPath
  Var ISVisionEdit
  Var ISQwenEdit

  Page custom ISModelPage ISModelLeave

  Function ISModelPage
    ${If} ${Silent}
    ${OrIf} ${isUpdated}
      Abort
    ${EndIf}
    !ifndef INSTALL_MODE_PER_ALL_USERS
      ; The /currentuser switch alone does not mean this is an upgrade.
      ${If} $PerUserInstallationFolder != ""
      ${OrIf} $perMachineInstallationFolder != ""
        Abort
      ${EndIf}
    !endif

    !insertmacro MUI_HEADER_TEXT "$(IS_Models)" "$(IS_When)"
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      MessageBox MB_OK|MB_ICONSTOP "$(IS_PageFailed)"
      SetErrorLevel 1
      Quit
    ${EndIf}

    ${If} $ISModelFont == ""
      CreateFont $ISModelFont "$(^Font)" "$(^FontSize)" 700
    ${EndIf}
    ${NSD_CreateRadioButton} 3u 1u 242u 14u "$(IS_Light)"
    Pop $ISLight
    SendMessage $ISLight ${WM_SETFONT} $ISModelFont 0
    ${NSD_OnClick} $ISLight ISModelChanged
    ${NSD_CreateRadioButton} 3u 21u 242u 14u "$(IS_Standard)"
    Pop $ISStandard
    SendMessage $ISStandard ${WM_SETFONT} $ISModelFont 0
    ${NSD_OnClick} $ISStandard ISModelChanged
    ${NSD_CreateRadioButton} 3u 41u 292u 14u "$(IS_Skip)"
    Pop $ISSkip
    SendMessage $ISSkip ${WM_SETFONT} $ISModelFont 0
    ${NSD_OnClick} $ISSkip ISModelChanged
    ${NSD_CreateButton} 247u 0u 48u 15u "$(IS_Details)"
    Pop $0
    ${NSD_OnClick} $0 ISLightDetails
    ${NSD_CreateButton} 247u 20u 48u 15u "$(IS_Details)"
    Pop $0
    ${NSD_OnClick} $0 ISStandardDetails
    ${NSD_CreateLabel} 15u 55u 280u 17u "$(IS_Later)"
    Pop $0

    ${If} $ISUserData == ""
      SetShellVarContext current
      StrCpy $ISUserData "$APPDATA\ImageStride"
      !ifdef INSTALL_REGISTRY_KEY
        ${If} $installMode == "all"
          SetShellVarContext all
        ${EndIf}
      !endif
    ${EndIf}
    Call ISModelRoot
    ${If} $ISVisionPath == ""
    ${OrIf} $ISVisionPath == "$ISDefaultRoot\models"
      StrCpy $ISVisionPath "$7\models"
    ${EndIf}
    ${If} $ISQwenPath == ""
    ${OrIf} $ISQwenPath == "$ISDefaultRoot\diffusion"
      StrCpy $ISQwenPath "$7\diffusion"
    ${EndIf}
    StrCpy $ISDefaultRoot "$7"
    ${NSD_CreateLabel} 3u 73u 292u 10u "$(IS_Vision)"
    Pop $0
    ${NSD_CreateDirRequest} 3u 84u 239u 15u "$ISVisionPath"
    Pop $ISVisionEdit
    ${NSD_OnChange} $ISVisionEdit ISPathChanged
    ${NSD_CreateBrowseButton} 247u 84u 48u 15u "$(IS_Browse)"
    Pop $0
    ${NSD_OnClick} $0 ISBrowseVision
    ${NSD_CreateLabel} 3u 107u 292u 10u "$(IS_Qwen)"
    Pop $0
    ${NSD_CreateDirRequest} 3u 118u 239u 15u "$ISQwenPath"
    Pop $ISQwenEdit
    ${NSD_OnChange} $ISQwenEdit ISPathChanged
    ${NSD_CreateBrowseButton} 247u 118u 48u 15u "$(IS_Browse)"
    Pop $0
    ${NSD_OnClick} $0 ISBrowseQwen

    ; Only restore an explicit choice after Back. On first entry all
    ; three buttons remain unchecked, including Skip.
    GetDlgItem $0 $HWNDPARENT 1
    ${If} $ISModelChoice == "light"
      ${NSD_Check} $ISLight
    ${ElseIf} $ISModelChoice == "standard"
      ${NSD_Check} $ISStandard
    ${ElseIf} $ISModelChoice == "skip"
      ${NSD_Check} $ISSkip
    ${Else}
      EnableWindow $0 0
    ${EndIf}
    nsDialogs::Show
  FunctionEnd

  Function ISLightDetails
    Pop $0
    MessageBox MB_OK "$(IS_LightTools)"
  FunctionEnd

  Function ISStandardDetails
    Pop $0
    MessageBox MB_OK "$(IS_StandardTools)"
  FunctionEnd

  Function ISPathChanged
    Pop $0
    ${If} $0 == $ISVisionEdit
      ${NSD_GetText} $ISVisionEdit $ISVisionPath
    ${Else}
      ${NSD_GetText} $ISQwenEdit $ISQwenPath
    ${EndIf}
  FunctionEnd

  Function ISBrowseVision
    Pop $0
    nsDialogs::SelectFolderDialog "$(IS_Vision)" "$ISVisionPath"
    Pop $0
    ${If} $0 != error
      ${NSD_SetText} $ISVisionEdit "$0"
    ${EndIf}
  FunctionEnd

  Function ISBrowseQwen
    Pop $0
    nsDialogs::SelectFolderDialog "$(IS_Qwen)" "$ISQwenPath"
    Pop $0
    ${If} $0 != error
      ${NSD_SetText} $ISQwenEdit "$0"
    ${EndIf}
  FunctionEnd

  ; Read-only initial validation. The app revalidates the locations and
  ; permissions in the actual user's context before accepting the request.
  Function ISModelRoot
    StrCpy $7 "$INSTDIR"
    !ifdef allowToChangeInstallationDirectory
      ${StrContains} $0 "${APP_FILENAME}" $INSTDIR
      ${If} $0 == ""
        StrCpy $7 "$INSTDIR\${APP_FILENAME}"
      ${EndIf}
    !endif
  FunctionEnd

  Function ISCheckPath
    StrCpy $9 "invalid"
    StrCpy $2 $0 2 1
    StrCmp $2 ":\" 0 done
    System::Call 'kernel32::GetFullPathNameW(w r0,i ${NSIS_MAX_STRLEN},w .r2,p 0)i.r3'
    IntCmp $3 260 done 0 done
    StrCmp $3 0 done
    StrCmp $0 $2 0 done
    System::Call 'shlwapi::PathIsRootW(w r0)i.r3'
    StrCmp $3 0 0 done
    StrCmp $0 "$PICTURES" done
    StrCmp $0 "$DOCUMENTS" done
    StrCmp $0 "$DESKTOP" done
    StrCpy $2 $0 3
    System::Call 'kernel32::GetDriveTypeW(w r2)i.r3'
    StrCmp $3 2 +2
    StrCmp $3 3 0 done
    StrCpy $2 $ISUserData
    StrCmp $0 "$ISUserData\$1" paths
    System::Call 'shlwapi::PathIsPrefixW(w r2,w r0)i.r3'
    StrCmp $3 0 0 done
    System::Call 'shlwapi::PathIsPrefixW(w r0,w r2)i.r3'
    StrCmp $3 0 0 done
    paths:
      StrCmp $0 "$7\$1" ancestor
      System::Call 'shlwapi::PathIsPrefixW(w r0,w r7)i.r3'
      StrCmp $3 0 0 done
      System::Call 'shlwapi::PathIsPrefixW(w r7,w r0)i.r3'
      StrCmp $3 0 0 done
    ancestor:
      System::Call 'kernel32::GetFileAttributesW(w r0)i.r3 ?e'
      Pop $4
      StrCmp $3 -1 0 existing
      StrCmp $4 2 parent
      StrCmp $4 3 parent done
    existing:
      IntOp $3 $3 & 0x410
      StrCmp $3 16 0 done
    parent:
      ${GetParent} "$0" $0
      StrLen $3 $0
      IntCmp $3 2 ok ok ancestor
    ok:
      StrCpy $9 ""
    done:
  FunctionEnd

  Function ISModelChanged
    Pop $0
    ${If} $0 == $ISLight
      StrCpy $ISModelChoice "light"
    ${ElseIf} $0 == $ISStandard
      StrCpy $ISModelChoice "standard"
    ${ElseIf} $0 == $ISSkip
      StrCpy $ISModelChoice "skip"
    ${Else}
      Return
    ${EndIf}
    GetDlgItem $0 $HWNDPARENT 1
    EnableWindow $0 1
  FunctionEnd

  Function ISModelLeave
    ; A keyboard shortcut or an explicit Next command must not bypass
    ; the requirement to choose, even when the button is disabled.
    ${If} $ISModelChoice == ""
      Abort
    ${EndIf}
    Call ISModelRoot
    StrCpy $0 $ISVisionPath
    StrCpy $1 "models"
    Call ISCheckPath
    StrCmp $9 "" 0 invalid
    StrCpy $0 $ISQwenPath
    StrCpy $1 "diffusion"
    Call ISCheckPath
    StrCmp $9 "" 0 invalid
    StrCpy $0 "$ISVisionPath"
    StrCpy $1 "$ISQwenPath"
    System::Call 'shlwapi::PathIsPrefixW(w r0,w r1)i.r3'
    StrCmp $3 0 0 invalid
    System::Call 'shlwapi::PathIsPrefixW(w r1,w r0)i.r3'
    StrCmp $3 0 0 invalid
    Return
    invalid:
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(IS_BadPath)"
      Abort
  FunctionEnd
!macroend

; Write exact UTF-16 code units, including non-ASCII install paths.
; The bundled x86 stub can truncate FileWriteUTF16LE to an empty file.
!macro ISWriteWide Text
  StrCpy $5 "${Text}"
  StrLen $6 $5
  IntOp $6 $6 * 2
  System::Call 'kernel32::WriteFile(p r0, w r5, i r6, *i .r7, p 0)i.r8'
  ${If} $8 == 0
  ${OrIf} $7 != $6
    SetErrors
  ${EndIf}
!macroend

!macro customInstall
  ; Auto-update uses /currentuser. A machine-wide install must not
  ; accidentally acquire a second, per-user copy. The isolated wizard
  ; test host has no registry configuration or installation mode.
  !ifdef INSTALL_REGISTRY_KEY
    ClearErrors
    FileOpen $0 "$INSTDIR\resources\ImageStride-edition" w
    ${IfNot} ${Errors}
      ${If} $installMode == "CurrentUser"
        !insertmacro ISWriteWide "$INSTDIR"
      ${Else}
        !insertmacro ISWriteWide "manual"
      ${EndIf}
      FileClose $0
    ${EndIf}
    ClearErrors
  !endif
  ; Discard stale installer intents only. Never write into an existing profile.
  Delete "$INSTDIR\resources\model-selection.ini"
  Delete "$INSTDIR\resources\model-locations.ini"
  ClearErrors
  ${If} $ISModelChoice != ""
  ${AndIfNot} ${Silent}
  ${AndIfNot} ${isUpdated}
    System::Call 'kernel32::GetSystemTimeAsFileTime(*l .r1)'
    FileOpen $0 "$INSTDIR\resources\model-selection.ini" w
    ${IfNot} ${Errors}
      FileWrite $0 "[models]$\r$\nbatch=$1$\r$\nchoice=$ISModelChoice$\r$\n"
      FileClose $0
    ${EndIf}
    ${If} $ISVisionPath == "$ISDefaultRoot\models"
      StrCpy $ISVisionPath ""
    ${EndIf}
    ${If} $ISQwenPath == "$ISDefaultRoot\diffusion"
      StrCpy $ISQwenPath ""
    ${EndIf}
    ${If} $ISVisionPath != ""
    ${OrIf} $ISQwenPath != ""
      FileOpen $0 "$INSTDIR\resources\model-locations.ini" w
      ${IfNot} ${Errors}
        FileWriteWord $0 0xFEFF
        !insertmacro ISWriteWide "[models]$\r$\nprofile=$ISUserData$\r$\n"
        !insertmacro ISWriteWide "models=$ISVisionPath$\r$\ndiffusion=$ISQwenPath$\r$\n"
        FileClose $0
      ${EndIf}
    ${EndIf}
    ${If} ${Errors}
      MessageBox MB_OK|MB_ICONINFORMATION "$(IS_SaveFailed)"
      ClearErrors
    ${EndIf}
  ${EndIf}
!macroend

; Override electron-builder's process termination in setup AND uninstall.
; Only 603 means no matching process (https://nsis.sourceforge.io/NsProcess_plugin).
; Keep the old program intact if another copy is running or detection fails.
!macro customCheckAppRunning
  Push $0
  Push $1
  StrCpy $1 120
  ISWaitForExit:
    nsProcess::_FindProcess "${APP_EXECUTABLE_FILENAME}"
    Pop $0
    StrCmp $0 603 ISAppClosed
    StrCmp $0 0 0 ISAppBusy
    Sleep 250
    IntOp $1 $1 - 1
    StrCmp $1 0 ISAppBusy ISWaitForExit
  ISAppBusy:
    MessageBox MB_OK|MB_ICONSTOP "$(IS_CloseApp)"
    SetErrorLevel 32
    Quit
  ISAppClosed:
  Pop $1
  Pop $0
!macroend
