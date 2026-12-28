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
  !insertmacro ISLabel Models "选择本地 AI 模型（可选）" "Local AI models (optional)"
  !insertmacro ISLabel When "首次启动确认协议后优先国内直连下载，照片留在本机。也可稍后在「模型与算法」选择。" "Downloads start after consent, using sources in China first. Photos stay local. You can add models later."
  !insertmacro ISLabel Portrait "人像精修" "Portrait retouching"
  !insertmacro ISLabel Face "人脸精修" "Face retouching"
  !insertmacro ISLabel Abpn "神经网络祛瑕" "AI blemish removal"
  !insertmacro ISLabel Smooth "AI 匀肤" "AI even skin tone"
  !insertmacro ISLabel Selection "识别与抠图" "Detection and cutouts"
  !insertmacro ISLabel Yunet "合照增强" "Group enhancement"
  !insertmacro ISLabel Segment "智能分区" "Smart masks"
  !insertmacro ISLabel Matte "精细抠图" "Fine portrait matting"
  !insertmacro ISLabel Pose "身形识别" "Body pose"
  !insertmacro ISLabel Skip "暂不下载" "Skip for now"
  !insertmacro ISLabel Lite "轻量姿态" "Lightweight pose"
  !insertmacro ISLabel Heavy "高精姿态" "Precise pose"
  !insertmacro ISLabel Detail "AI 超清" "AI upscale"
  !insertmacro ISLabel Sface "跨照片人物匹配" "Match people"
  !insertmacro ISLabel Depth "光影与景深" "Light and depth"
  !insertmacro ISLabel Denoise "AI 降噪" "AI denoise"
  !insertmacro ISLabel Sam "点击选物（两项）" "Select object (2 files)"
  !insertmacro ISLabel NoModels "仅安装软件，不下载模型。" "Install the app only. No models will be downloaded."
  !insertmacro ISLabel Total "已选 $2 份模型文件，首次启动预计下载 $3.$4 MiB。" "Files selected  $2   ·   Download at first launch  $3.$4 MiB"
  !insertmacro ISLabel SaveFailed "模型选择未能保存。安装完成后，请在软件的「模型中心」添加所需模型。" "Could not save the selection. Add models in Model Center after setup."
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
!macro customHeader
  !include "${PROJECT_DIR}\desktop\installer\directory.nsh"
!macroend

!macro customUnInstall
  StrCpy $ISCandidate "$INSTDIR"
  Call un.ISValidate
  !insertmacro ISRequireSafeDirectory
!macroend

!macro ISModelCheck Key X Y Width Label
  ${NSD_CreateCheckBox} ${X} ${Y} ${Width} 12u "${Label}"
  Pop $IS${Key}Control
  ${NSD_SetState} $IS${Key}Control $IS${Key}
  ${NSD_OnClick} $IS${Key}Control ISModelChanged
!macroend

!macro ISModelAdd Id Bytes
  ${If} $ISModelIds != ""
    StrCpy $ISModelIds "$ISModelIds,"
  ${EndIf}
  StrCpy $ISModelIds "$ISModelIds${Id}"
  IntOp $1 $1 + ${Bytes}
  IntOp $2 $2 + 1
!macroend

!macro customPageAfterChangeDir
  !include nsDialogs.nsh
  Var ISFaceControl
  Var ISYunetControl
  Var ISAbpnControl
  Var ISSmoothControl
  Var ISSegmentControl
  Var ISMatteControl
  Var ISDetailControl
  Var ISDetail
  Var ISDepthControl
  Var ISDepth
  Var ISSfaceControl
  Var ISSface
  Var ISDenoiseControl
  Var ISDenoise
  Var ISSamControl
  Var ISSam
  Var ISPoseControl
  Var ISFace
  Var ISYunet
  Var ISAbpn
  Var ISSmooth
  Var ISSegment
  Var ISMatte
  Var ISPose
  Var ISModelTotal
  Var ISModelIds

  Page custom ISModelPage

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
      Abort
    ${EndIf}

    ${NSD_CreateGroupBox} 0 0 146u 66u "$(IS_Portrait)"
    Pop $0
    !insertmacro ISModelCheck Face 9u 14u 134u "$(IS_Face)   3.6 MiB"
    !insertmacro ISModelCheck Abpn 9u 31u 134u "$(IS_Abpn)   217.1 MiB"
    !insertmacro ISModelCheck Smooth 9u 48u 134u "$(IS_Smooth)   51.2 MiB"

    ${NSD_CreateGroupBox} 152u 0 146u 66u "$(IS_Selection)"
    Pop $0
    !insertmacro ISModelCheck Yunet 161u 14u 134u "$(IS_Yunet)   0.22 MiB"
    !insertmacro ISModelCheck Segment 161u 31u 134u "$(IS_Segment)   15.6 MiB"
    !insertmacro ISModelCheck Matte 161u 48u 134u "$(IS_Matte)   24.7 MiB"

    ${NSD_CreateLabel} 3u 77u 48u 12u "$(IS_Pose)"
    Pop $0
    ${NSD_CreateDropList} 53u 74u 125u 60u ""
    Pop $ISPoseControl
    ${NSD_CB_AddString} $ISPoseControl "$(IS_Skip)"
    ${NSD_CB_AddString} $ISPoseControl "$(IS_Lite)   5.5 MiB"
    ${NSD_CB_AddString} $ISPoseControl "$(IS_Heavy)   29.2 MiB"
    ${NSD_CB_SetSelectionIndex} $ISPoseControl $ISPose
    ${NSD_OnChange} $ISPoseControl ISModelChanged
    !insertmacro ISModelCheck Detail 190u 76u 106u "$(IS_Detail)   4.6 MiB"

    !insertmacro ISModelCheck Sface 4u 92u 145u "$(IS_Sface)   36.9 MiB"
    !insertmacro ISModelCheck Depth 156u 92u 140u "$(IS_Depth)   94.5 MiB"
    !insertmacro ISModelCheck Denoise 4u 108u 145u "$(IS_Denoise)   124.5 MiB"
    !insertmacro ISModelCheck Sam 156u 108u 140u "$(IS_Sam) 147.4 MiB"
    ${NSD_CreateLabel} 3u 125u 295u 13u ""
    Pop $ISModelTotal
    Push 0
    Call ISModelChanged
    nsDialogs::Show
  FunctionEnd

  Function ISModelChanged
    Pop $0
    ${NSD_GetState} $ISFaceControl $ISFace
    ${NSD_GetState} $ISYunetControl $ISYunet
    ${NSD_GetState} $ISAbpnControl $ISAbpn
    ${NSD_GetState} $ISSmoothControl $ISSmooth
    ${NSD_GetState} $ISSegmentControl $ISSegment
    ${NSD_GetState} $ISMatteControl $ISMatte
    ${NSD_GetState} $ISDetailControl $ISDetail
    ${NSD_GetState} $ISSfaceControl $ISSface
    ${NSD_GetState} $ISDepthControl $ISDepth
    ${NSD_GetState} $ISDenoiseControl $ISDenoise
    ${NSD_GetState} $ISSamControl $ISSam
    ${NSD_CB_GetSelectionIndex} $ISPoseControl $ISPose

    ${If} $0 == $ISFaceControl
    ${AndIf} $ISFace == 0
      StrCpy $ISYunet 0
      StrCpy $ISAbpn 0
      StrCpy $ISSmooth 0
      StrCpy $ISSface 0
      ${NSD_Uncheck} $ISSfaceControl
      ${NSD_Uncheck} $ISYunetControl
      ${NSD_Uncheck} $ISAbpnControl
      ${NSD_Uncheck} $ISSmoothControl
    ${ElseIf} $ISYunet == 1
    ${OrIf} $ISAbpn == 1
    ${OrIf} $ISSmooth == 1
    ${OrIf} $ISSface == 1
      StrCpy $ISFace 1
      ${NSD_Check} $ISFaceControl
    ${EndIf}

    StrCpy $ISModelIds ""
    StrCpy $1 0
    StrCpy $2 0
    ${If} $ISFace == 1
      !insertmacro ISModelAdd face 3758596
    ${EndIf}
    ${If} $ISPose == 1
      !insertmacro ISModelAdd pose-lite 5777746
    ${ElseIf} $ISPose == 2
      !insertmacro ISModelAdd pose-heavy 30664242
    ${EndIf}
    ${If} $ISYunet == 1
      !insertmacro ISModelAdd yunet 232589
    ${EndIf}
    ${If} $ISSegment == 1
      !insertmacro ISModelAdd segment 16371837
    ${EndIf}
    ${If} $ISMatte == 1
      !insertmacro ISModelAdd matte 25888640
    ${EndIf}
    ${If} $ISAbpn == 1
      !insertmacro ISModelAdd abpn 227618450
    ${EndIf}
    ${If} $ISSmooth == 1
      !insertmacro ISModelAdd smooth 53646276
    ${EndIf}
    ${If} $ISDetail == 1
      !insertmacro ISModelAdd detail 4872481
    ${EndIf}
    ${If} $ISSface == 1
      !insertmacro ISModelAdd sface 38696353
    ${EndIf}
    ${If} $ISDepth == 1
      !insertmacro ISModelAdd depth-full 99060839
    ${EndIf}
    ${If} $ISDenoise == 1
      !insertmacro ISModelAdd drunet 130589232
    ${EndIf}
    ${If} $ISSam == 1
      !insertmacro ISModelAdd sam-encoder 138018779
      !insertmacro ISModelAdd sam-decoder 16508159
    ${EndIf}
    ${If} $2 == 0
      ${NSD_SetText} $ISModelTotal "$(IS_NoModels)"
    ${Else}
      ; Round the byte count to tenths without overflowing a 32-bit integer.
      IntOp $1 $1 + 52429
      IntOp $3 $1 / 1048576
      IntOp $4 $1 % 1048576
      IntOp $4 $4 * 10
      IntOp $4 $4 / 1048576
      ${NSD_SetText} $ISModelTotal "$(IS_Total)"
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
  ${If} $ISModelIds != ""
  ${AndIfNot} ${Silent}
    System::Call 'kernel32::GetSystemTimeAsFileTime(*l .r1)'
    FileOpen $0 "$INSTDIR\resources\model-selection.ini" w
    ${IfNot} ${Errors}
      FileWrite $0 "[models]$\r$\nbatch=$1$\r$\nids=$ISModelIds$\r$\n"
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
