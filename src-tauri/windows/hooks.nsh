; Explorer integration. Adds NoteEasy as a choice; never changes default apps.
; SHCTX is the current user for a normal install.

!macro NOTEEASY_ADD_EXT ext
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe\SupportedTypes" ".${ext}" ""
  WriteRegStr SHCTX "Software\Classes\.${ext}\OpenWithList\${MAINBINARYNAME}.exe" "" ""
!macroend

!macro NOTEEASY_REMOVE_EXT ext
  DeleteRegKey SHCTX "Software\Classes\.${ext}\OpenWithList\${MAINBINARYNAME}.exe"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Right-click any file > "Open in NoteEasy"
  WriteRegStr SHCTX "Software\Classes\*\shell\${PRODUCTNAME}" "" "Open in ${PRODUCTNAME}"
  WriteRegStr SHCTX "Software\Classes\*\shell\${PRODUCTNAME}" "Icon" '"$INSTDIR\${MAINBINARYNAME}.exe",0'
  WriteRegStr SHCTX "Software\Classes\*\shell\${PRODUCTNAME}\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'

  ; "Open with" list
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe" "FriendlyAppName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
  !insertmacro NOTEEASY_ADD_EXT "txt"
  !insertmacro NOTEEASY_ADD_EXT "text"
  !insertmacro NOTEEASY_ADD_EXT "log"
  !insertmacro NOTEEASY_ADD_EXT "md"
  !insertmacro NOTEEASY_ADD_EXT "markdown"
  !insertmacro NOTEEASY_ADD_EXT "mdown"
  !insertmacro NOTEEASY_ADD_EXT "mkd"
  !insertmacro NOTEEASY_ADD_EXT "mdx"
  !insertmacro NOTEEASY_ADD_EXT "rtf"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey SHCTX "Software\Classes\*\shell\${PRODUCTNAME}"
  DeleteRegKey SHCTX "Software\Classes\Applications\${MAINBINARYNAME}.exe"
  !insertmacro NOTEEASY_REMOVE_EXT "txt"
  !insertmacro NOTEEASY_REMOVE_EXT "text"
  !insertmacro NOTEEASY_REMOVE_EXT "log"
  !insertmacro NOTEEASY_REMOVE_EXT "md"
  !insertmacro NOTEEASY_REMOVE_EXT "markdown"
  !insertmacro NOTEEASY_REMOVE_EXT "mdown"
  !insertmacro NOTEEASY_REMOVE_EXT "mkd"
  !insertmacro NOTEEASY_REMOVE_EXT "mdx"
  !insertmacro NOTEEASY_REMOVE_EXT "rtf"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
