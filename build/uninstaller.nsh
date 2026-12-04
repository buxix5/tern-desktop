; Keep app-owned data when updating or uninstalling.
; Portable data lives in $INSTDIR\data, so the default NSIS cleanup would remove it.
;
; Protection happens in two layers:
;   1. customInit/customInstall: the *new* installer moves data out before the old
;      uninstaller runs, then restores it after the new files are in place. This
;      does not depend on the old uninstaller's macros.
;   2. customRemoveFiles: fallback for direct uninstall.

!ifndef BUILD_UNINSTALLER
Var /GLOBAL TERN_DATA_STAGE

!macro customInit
  StrCpy $TERN_DATA_STAGE ""
  ${if} ${FileExists} "$INSTDIR\data\*.*"
    StrCpy $TERN_DATA_STAGE "$INSTDIR\..\TERN-data-preserve"
    RMDir /r "$TERN_DATA_STAGE"
    ClearErrors
    Rename "$INSTDIR\data" "$TERN_DATA_STAGE"
    ${If} ${Errors}
      Abort "Unable to move TERN data folder before update. 无法在更新前移出 TERN 数据文件夹，已中止。"
    ${EndIf}
  ${endif}
!macroend

!macro customInstall
  ${if} $TERN_DATA_STAGE != ""
  ${andIf} ${FileExists} "$TERN_DATA_STAGE\*.*"
    RMDir /r "$INSTDIR\data"
    ClearErrors
    Rename "$TERN_DATA_STAGE" "$INSTDIR\data"
    ${If} ${Errors}
      DetailPrint "TERN data preserved at: $TERN_DATA_STAGE"
    ${EndIf}
    StrCpy $TERN_DATA_STAGE ""
  ${endif}
!macroend
!endif

!macro customRemoveFiles
  StrCpy $R9 "$INSTDIR\data"
  ${if} ${isUpdated}
    StrCpy $R8 "$INSTDIR\..\TERN-data-update"
    ${if} ${FileExists} "$R9\*.*"
      RMDir /r "$R8"
      ClearErrors
      Rename "$R9" "$R8"
      IfErrors 0 +2
        Abort "Unable to preserve TERN data folder. 无法保留 TERN 数据文件夹，已中止。"
    ${endif}
    SetOutPath $TEMP
    RMDir /r $INSTDIR
    ${if} ${FileExists} "$R8\*.*"
      CreateDirectory "$INSTDIR"
      Rename "$R8" "$R9"
    ${endif}
  ${else}
    StrCpy $R7 "keep"
    IfSilent ternRemoveNow
    MessageBox MB_YESNO|MB_ICONQUESTION "Keep the TERN data folder (settings, chats and engines)?$\r$\n保留 TERN 的 data 数据文件夹（设置、会话与引擎）？" IDYES ternRemoveNow IDNO ternDiscardData
    ternDiscardData:
      StrCpy $R7 "delete"
    ternRemoveNow:
    ${if} $R7 == "keep"
      StrCpy $R8 "$INSTDIR\..\TERN-data"
      RMDir /r "$R8"
      ${if} ${FileExists} "$R9\*.*"
        ClearErrors
        Rename "$R9" "$R8"
        IfErrors 0 +2
          Abort "Unable to preserve TERN data folder. 无法保留 TERN 数据文件夹，已中止。"
      ${endif}
    ${endif}
    SetOutPath $TEMP
    RMDir /r $INSTDIR
    ${if} $R7 == "keep"
      ${if} ${FileExists} "$R8\*.*"
        MessageBox MB_OK|MB_ICONINFORMATION "TERN data was kept at:$\r$\n$R8$\r$\n$\r$\nTERN 数据已保留：$R8"
      ${endif}
    ${endif}
  ${endif}
!macroend
