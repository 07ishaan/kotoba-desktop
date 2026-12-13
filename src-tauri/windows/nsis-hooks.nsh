!macro NSIS_HOOK_POSTINSTALL
  CreateShortcut "$SMPROGRAMS\Kotoba.lnk" "$INSTDIR\voice-language-tutor.exe"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$SMPROGRAMS\Kotoba.lnk"
!macroend
