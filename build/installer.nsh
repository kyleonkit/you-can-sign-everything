; Adds "You Can Sign Everything" to Explorer's right-click "Open with" list for PDFs,
; without taking over the default PDF app. Per-user (HKCU), removed on uninstall.
!define YCSE_PROGID "YouCanSignEverything.pdf"

!macro customInstall
  WriteRegStr HKCU "Software\Classes\${YCSE_PROGID}" "" "PDF Document"
  WriteRegStr HKCU "Software\Classes\${YCSE_PROGID}" "FriendlyTypeName" "PDF Document"
  WriteRegStr HKCU "Software\Classes\${YCSE_PROGID}\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr HKCU "Software\Classes\${YCSE_PROGID}\shell\open" "FriendlyAppName" "You Can Sign Everything"
  WriteRegStr HKCU "Software\Classes\${YCSE_PROGID}\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegStr HKCU "Software\Classes\.pdf\OpenWithProgids" "${YCSE_PROGID}" ""

  WriteRegStr HKCU "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}" "FriendlyAppName" "You Can Sign Everything"
  WriteRegStr HKCU "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}\SupportedTypes" ".pdf" ""
  WriteRegStr HKCU "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr HKCU "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'

  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend

!macro customUnInstall
  ; an auto-update runs the old uninstaller first; keep the entries in that case
  ${ifNot} ${isUpdated}
  DeleteRegValue HKCU "Software\Classes\.pdf\OpenWithProgids" "${YCSE_PROGID}"
  DeleteRegKey HKCU "Software\Classes\${YCSE_PROGID}"
  DeleteRegKey HKCU "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}"
  ${endIf}
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend
