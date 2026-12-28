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

!ifndef BUILD_UNINSTALLER
  !insertmacro ISLabel Directory "请使用默认目录，或选择一个专用空目录。已有安装可原位升级。请将照片、模型、项目和代码保存在安装目录之外。" "Use the default or an empty folder, or upgrade in place. Keep photos, models, projects and code outside the app folder."
  !insertmacro ISLabel Accept "我已阅读并同意《用户协议》和《软件许可证》" "I have read and accept the User Agreement and Software License."
  !insertmacro ISLabel Terms "请阅读 ImageStride 用户协议和 CC BY-NC-SA 4.0 软件许可证。可用滚轮或翻页键查看全文。" "Read the ImageStride User Agreement and CC BY-NC-SA 4.0 license. Scroll or press Page Down to read all terms."
  !insertmacro ISLabel Consent "同意条款后方可继续安装。如不同意，请点击「取消」退出。" "Accept the terms to continue or click Cancel to exit."
  !insertmacro ISLabel Finish "安装完成。首次启动时，请再次确认协议。确认前不会打开项目或下载模型。" "Setup is complete. Confirm the terms at first launch before opening projects or downloading models."
  !insertmacro ISLabel ReadAgain "再次阅读用户协议和软件许可证" "Review the agreement and license"
  !insertmacro ISLabel Models "选择本地 AI 模型" "Choose local AI models"
  !insertmacro ISLabel When "请选择一项再继续。安装时不下载模型，照片始终保存在本机。" "Select one option to continue. No models are downloaded during setup."
  !insertmacro ISLabel Skip "暂不下载    0 MiB    仅安装软件" "Skip for now    0 MiB    Install the app only"
  !insertmacro ISLabel Later "以后可在「设置 → 高级设置 → 模型与算法」自选或导入模型。" "Add models later in Settings → Advanced settings → Models && Algorithms."
  !insertmacro ISLabel Confirm "选择模型后，首次打开软件时需先接受协议，再确认下载。$\r$\n确认后才会联网，优先使用国内直连。" "To get models, accept the terms and confirm the download at first launch. The app then tries sources in China first."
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

!macro customUnInstall
  StrCpy $ISCandidate "$INSTDIR"
  Call un.ISValidate
  !insertmacro ISRequireSafeDirectory
!macroend

!macro customPageAfterChangeDir
  !include nsDialogs.nsh
  !insertmacro ISLoadLayout
  !insertmacro ISLabel Light "轻量模型    ${IS_LIGHT_COUNT} 项 · 共 ${IS_LIGHT_SIZE}    适合预览和批量处理" "Lightweight models    ${IS_LIGHT_COUNT} models · ${IS_LIGHT_SIZE}    Previews and batches"
  !insertmacro ISLabel Standard "精细模型    ${IS_STANDARD_COUNT} 项 · 共 ${IS_STANDARD_SIZE}    适合精修，含降噪和匀肤" "High-detail models    ${IS_STANDARD_COUNT} models · ${IS_STANDARD_SIZE}    Denoising and skin retouching"
  !insertmacro ISLabel LightTools "包含${IS_LIGHT_MODELS_ZH}。" "Includes ${IS_LIGHT_MODELS_EN}."
  !insertmacro ISLabel StandardTools "包含${IS_STANDARD_MODELS_ZH}。" "Includes ${IS_STANDARD_MODELS_EN}."
  Var ISLight
  Var ISStandard
  Var ISSkip
  Var ISModelChoice
  Var ISModelFont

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
    ${NSD_CreateRadioButton} 3u 0u 292u 13u "$(IS_Light)"
    Pop $ISLight
    SendMessage $ISLight ${WM_SETFONT} $ISModelFont 0
    ${NSD_OnClick} $ISLight ISModelChanged
    ${NSD_CreateLabel} 15u 14u 280u 26u "$(IS_LightTools)"
    Pop $0
    ${NSD_CreateRadioButton} 3u 41u 292u 13u "$(IS_Standard)"
    Pop $ISStandard
    SendMessage $ISStandard ${WM_SETFONT} $ISModelFont 0
    ${NSD_OnClick} $ISStandard ISModelChanged
    ${NSD_CreateLabel} 15u 55u 280u 33u "$(IS_StandardTools)"
    Pop $0
    ${NSD_CreateRadioButton} 3u 89u 292u 13u "$(IS_Skip)"
    Pop $ISSkip
    SendMessage $ISSkip ${WM_SETFONT} $ISModelFont 0
    ${NSD_OnClick} $ISSkip ISModelChanged
    ${NSD_CreateLabel} 15u 103u 280u 17u "$(IS_Later)"
    Pop $0
    ${NSD_CreateLabel} 3u 122u 292u 18u "$(IS_Confirm)"
    Pop $0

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
  FunctionEnd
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
        FileWriteUTF16LE $0 "$INSTDIR"
      ${Else}
        FileWriteUTF16LE $0 "manual"
      ${EndIf}
      FileClose $0
    ${EndIf}
    ClearErrors
  !endif
  ; Only the previous installation's optional selection marker can be stale.
  Delete "$INSTDIR\resources\model-selection.ini"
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
