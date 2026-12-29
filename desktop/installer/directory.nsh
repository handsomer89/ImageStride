; Validate before starting an old uninstaller or writing application files.
; Only the program slot is registered with NSIS and recursively removed.
; Every candidate is read-only here. Do not use a manifest from that path.
!ifdef BUILD_UNINSTALLER
  !define IS_PREFIX "un."
!else
  !define IS_PREFIX ""
!endif

Var ISCandidate
Var ISRoot
Var ISPath
Var ISError

!macro ISRequireSafeDirectory
  ${If} $ISError != ""
    MessageBox MB_ICONSTOP|MB_OK "$ISError$\r$\n$\r$\n$ISCandidate" /SD IDOK
    SetErrorLevel 32
    Quit
  ${EndIf}
!macroend

; $ISPath is a relative path. Only descend into known package directories.
; Reject reparse points even if the directory or file name is expected.
Function ${IS_PREFIX}ISScan
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  StrCpy $0 $ISPath
  ClearErrors
  FindFirst $1 $2 "$ISRoot\$0*.*"
  IfErrors unreadable
  loop:
    StrCmp $2 "" close
    StrCmp $2 "." next
    StrCmp $2 ".." next
    StrCpy $ISPath "$0$2"
    StrCpy $3 "$ISRoot\$ISPath"
    System::Call 'kernel32::GetFileAttributesW(w r3)i.r4'
    IntOp $4 $4 & 0x410
    StrCmp $4 16 folder
    StrCmp $4 0 0 unexpected
    !insertmacro ISKnownFile
    Goto unexpected
  folder:
    !insertmacro ISKnownDirectory
    Goto unexpected
  knownDirectory:
    StrCpy $ISPath "$ISPath\"
    Call ${IS_PREFIX}ISScan
    StrCmp $ISError "" next close
  unexpected:
    StrCpy $ISError "$(IS_ExtraFiles)$\r$\n$ISPath"
    Goto close
  knownFile:
  next:
    FindNext $1 $2
    Goto loop
  close:
    FindClose $1
    Goto done
  unreadable:
    StrCpy $ISError "$(IS_Unreadable)"
  done:
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

!macro ISProtectData Folder
  StrCpy $2 "${Folder}\"
  StrLen $3 $2
  StrCpy $1 "$ISRoot\" $3
  StrCmp $1 $2 done
!macroend

Function ${IS_PREFIX}ISValidate
  Push $0
  Push $1
  Push $2
  Push $3
  StrCpy $ISError "$(IS_Protected)"
  StrCpy $0 $ISCandidate
  System::Call 'shlwapi::PathIsRelativeW(w r0)i.r1'
  StrCmp $1 0 0 done
  ; NSIS GetFullPathName needs an existing target. The Win32 version also
  ; canonicalizes an as-yet uncreated installation path.
  System::Call 'kernel32::GetFullPathNameW(w r0,i ${NSIS_MAX_STRLEN},w .r2,p 0)i.r1'
  IntCmp $1 ${NSIS_MAX_STRLEN} done 0 done
  StrCmp $1 0 done
  StrCpy $ISRoot $2
  StrCpy $0 $ISRoot
  System::Call 'shlwapi::PathIsRootW(w r0)i.r1'
  StrCmp $1 0 0 done
  StrCmp $ISRoot "$PICTURES" done
  StrCmp $ISRoot "$DOCUMENTS" done
  StrCmp $ISRoot "$DESKTOP" done
  !insertmacro ISProtectData "$APPDATA\ImageStride"
  !insertmacro ISProtectData "$LOCALAPPDATA\ImageStride"

  StrCpy $ISError "$(IS_Unsafe)"
  System::Call 'kernel32::GetFileAttributesW(w r0)i.r1 ?e'
  Pop $2
  StrCmp $1 -1 0 existing
  ; Missing file or missing parent is expected for a fresh install.
  StrCmp $2 2 allowed
  StrCmp $2 3 allowed done
  existing:
    IntOp $1 $1 & 0x410
    StrCmp $1 16 0 done
    System::Call 'shlwapi::PathIsDirectoryEmptyW(w r0)i.r1'
    StrCmp $1 0 0 allowed
    StrCpy $ISError "$(IS_NotEmpty)"
    !ifndef BUILD_UNINSTALLER
      StrCmp $ISRoot "$PerUserInstallationFolder" installed
      StrCmp $ISRoot "$perMachineInstallationFolder" installed done
      installed:
    !endif
    IfFileExists "$ISRoot\${APP_EXECUTABLE_FILENAME}" 0 done
    IfFileExists "$ISRoot\resources\app.asar" 0 done
    !ifndef BUILD_UNINSTALLER
      IfFileExists "$ISRoot\${UNINSTALL_FILENAME}" 0 done
    !endif
    StrCpy $ISError ""
    StrCpy $ISPath ""
    Call ${IS_PREFIX}ISScan
    Goto done
  allowed:
    StrCpy $ISError ""
  done:
    Pop $3
    Pop $2
    Pop $1
    Pop $0
    ClearErrors
FunctionEnd

!ifndef BUILD_UNINSTALLER
  ; The wizard and /D select the resource root. An installed copy already
  ; points to its program slot. Never pass the resource root to uninstall.
  Function ISDestination
    StrCpy $0 "$ISCandidate" 4 -4
    ${If} $0 == "\app"
      ${If} $ISCandidate == $PerUserInstallationFolder
      ${OrIf} $ISCandidate == $perMachineInstallationFolder
        Call ISValidate
        Return
      ${EndIf}
    ${EndIf}

    ; A flat 1.1.0 installation must pass the full old guard before its
    ; uninstaller can run. Do not create app or any resources ahead of it.
    Call ISValidate
    ${If} $ISError != ""
      StrCmp $ISError "$(IS_NotEmpty)" 0 done
      ; After a normal uninstall data directories may remain.
      ; Do not inspect their contents or grant them to the uninstaller.
      FindFirst $1 $2 "$ISRoot\*.*"
      IfErrors done
      loop:
        StrCmp $2 "" accepted
        StrCmp $2 "." next
        StrCmp $2 ".." next
        StrCmp $2 "app" known
        StrCmp $2 "models" known
        StrCmp $2 "diffusion" known
        StrCmp $2 "engines" known
        StrCmp $2 "projects" known
        StrCmp $2 "cache" 0 reject
        known:
          StrCpy $3 "$ISRoot\$2"
          System::Call 'kernel32::GetFileAttributesW(w r3)i.r4'
          IntOp $4 $4 & 0x410
          StrCmp $4 16 0 reject
        next:
          FindNext $1 $2
          Goto loop
      reject:
        FindClose $1
        Return
      accepted:
        FindClose $1
    ${EndIf}
    StrCpy $ISCandidate "$ISRoot\app"
    Call ISValidate
    done:
  FunctionEnd

  ; Predict electron-builder's instFilesPre suffix while the user can still
  ; edit the path. An invalid destination disables Next without a popup.
  Function .onVerifyInstDir
    Push $0
    ${StrContains} $0 "${APP_FILENAME}" $INSTDIR
    StrCpy $ISCandidate "$INSTDIR"
    ${If} $0 == ""
      StrCpy $ISCandidate "$INSTDIR\${APP_FILENAME}"
    ${EndIf}
    Push $1
    Push $2
    Push $3
    Push $4
    Call ISDestination
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Pop $0
    ${If} $ISError != ""
      Abort
    ${EndIf}
  FunctionEnd

  ; Directory pages can be skipped (/S, /D or updates). Check the actual
  ; final destination and old install roots here, including a move upgrade.
  Section "-ImageStrideDirectoryCheck"
    StrCpy $ISCandidate "$INSTDIR"
    Call ISDestination
    !insertmacro ISRequireSafeDirectory
    StrCpy $INSTDIR "$ISRoot"
    ${If} $PerUserInstallationFolder != ""
    ${AndIf} $PerUserInstallationFolder != $INSTDIR
      StrCpy $ISCandidate "$PerUserInstallationFolder"
      Call ISValidate
      !insertmacro ISRequireSafeDirectory
    ${EndIf}
    ${If} $installMode == "all"
    ${AndIf} $perMachineInstallationFolder != ""
    ${AndIf} $perMachineInstallationFolder != $INSTDIR
      StrCpy $ISCandidate "$perMachineInstallationFolder"
      Call ISValidate
      !insertmacro ISRequireSafeDirectory
    ${EndIf}
  SectionEnd
!endif
