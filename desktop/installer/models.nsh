; The installer only records explicit choices. The desktop model manager owns
; the manifest, destination, download policy and checksum verification.

; electron-builder supplies MUI_PAGE_LICENSE and MUI_PAGE_FINISH. Customize
; those pages without replacing StartApp, silent setup or update handling.
!ifndef BUILD_UNINSTALLER
  !define MUI_DIRECTORYPAGE_TEXT_TOP "请使用默认目录，或选择一个专用空目录。已有安装可原位升级。请将照片、模型、项目和代码保存在安装目录之外。"
  !define MUI_LICENSEPAGE_CHECKBOX
  !define MUI_LICENSEPAGE_CHECKBOX_TEXT "我已阅读并同意《用户协议》和《软件许可证》"
  !define MUI_LICENSEPAGE_TEXT_TOP "请阅读 ImageStride 用户协议和 CC BY-NC-SA 4.0 软件许可证。可用滚轮或翻页键查看全文。"
  !define MUI_LICENSEPAGE_TEXT_BOTTOM "同意条款后方可继续安装。如不同意，请点击「取消」退出。"
  !define MUI_FINISHPAGE_TEXT "安装完成。首次启动时，请再次确认协议。确认前不会打开项目或下载模型。"
  !define MUI_FINISHPAGE_LINK "再次阅读用户协议和软件许可证"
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

    !insertmacro MUI_HEADER_TEXT "选择本地 AI 模型（可选）" "首次启动确认协议后优先国内直连下载，照片留在本机。也可稍后在「模型与算法」选择。"
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}

    ${NSD_CreateGroupBox} 0 0 146u 66u "人像精修"
    Pop $0
    !insertmacro ISModelCheck Face 9u 14u 134u "人脸精修   3.6 MiB"
    !insertmacro ISModelCheck Abpn 9u 31u 134u "神经网络祛瑕   217.1 MiB"
    !insertmacro ISModelCheck Smooth 9u 48u 134u "AI 匀肤   51.2 MiB"

    ${NSD_CreateGroupBox} 152u 0 146u 66u "识别与抠图"
    Pop $0
    !insertmacro ISModelCheck Yunet 161u 14u 134u "合照增强   0.22 MiB"
    !insertmacro ISModelCheck Segment 161u 31u 134u "智能分区   15.6 MiB"
    !insertmacro ISModelCheck Matte 161u 48u 134u "精细抠图   24.7 MiB"

    ${NSD_CreateLabel} 3u 77u 48u 12u "身形识别"
    Pop $0
    ${NSD_CreateDropList} 53u 74u 125u 60u ""
    Pop $ISPoseControl
    ${NSD_CB_AddString} $ISPoseControl "暂不下载"
    ${NSD_CB_AddString} $ISPoseControl "轻量姿态   5.5 MiB"
    ${NSD_CB_AddString} $ISPoseControl "高精姿态   29.2 MiB"
    ${NSD_CB_SetSelectionIndex} $ISPoseControl $ISPose
    ${NSD_OnChange} $ISPoseControl ISModelChanged
    !insertmacro ISModelCheck Detail 190u 76u 106u "AI 超清   4.6 MiB"

    !insertmacro ISModelCheck Sface 4u 92u 145u "跨照片人物匹配   36.9 MiB"
    !insertmacro ISModelCheck Depth 156u 92u 140u "光影与景深   94.5 MiB"
    !insertmacro ISModelCheck Denoise 4u 108u 145u "AI 降噪   124.5 MiB"
    !insertmacro ISModelCheck Sam 156u 108u 140u "点击选物（两项） 147.4 MiB"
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
      ${NSD_SetText} $ISModelTotal "仅安装软件，不下载模型。"
    ${Else}
      ; Round the byte count to tenths without overflowing a 32-bit integer.
      IntOp $1 $1 + 52429
      IntOp $3 $1 / 1048576
      IntOp $4 $1 % 1048576
      IntOp $4 $4 * 10
      IntOp $4 $4 / 1048576
      ${NSD_SetText} $ISModelTotal "已选 $2 份模型文件，首次启动预计下载 $3.$4 MiB。"
    ${EndIf}
  FunctionEnd
!macroend

!macro customInstall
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
      MessageBox MB_OK|MB_ICONINFORMATION "模型选择未能保存。安装完成后，请在软件的「模型中心」添加所需模型。"
      ClearErrors
    ${EndIf}
  ${EndIf}
!macroend
