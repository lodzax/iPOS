; Inventory POS - Windows installer (NSIS). Built by installer/build.sh; expects /DVERSION /DSTAGE /DOUTFILE /DICON.
Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "x64.nsh"

!ifndef VERSION
  !define VERSION "1.0.0"
!endif

Name "Inventory POS"
OutFile "${OUTFILE}"
InstallDir "$PROGRAMFILES64\Inventory POS"
InstallDirRegKey HKLM "Software\InventoryPOS" "InstallDir"
RequestExecutionLevel admin
SetCompressor /SOLID lzma
BrandingText "Inventory POS ${VERSION}"

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Inventory POS"
VIAddVersionKey "FileDescription" "Inventory Management and Point of Sale installer"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Inventory POS"

!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Start Inventory POS now"
!define MUI_FINISHPAGE_RUN_FUNCTION LaunchApp

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "Inventory POS requires 64-bit Windows 10 / Windows Server 2016 or later."
    Abort
  ${EndIf}
  SetRegView 64
FunctionEnd

; Launch un-elevated (via Explorer) so the server does not run with administrator rights.
Function LaunchApp
  Exec '"$WINDIR\explorer.exe" "$INSTDIR\launcher\start.vbs"'
FunctionEnd

Section "Inventory POS (required)" SecMain
  SectionIn RO
  SetRegView 64
  SetShellVarContext all

  ; upgrading: stop a running server so files can be replaced
  IfFileExists "$INSTDIR\launcher\stop.vbs" 0 +2
    ExecWait '"$SYSDIR\wscript.exe" "$INSTDIR\launcher\stop.vbs" /quiet'
  Sleep 800

  SetOutPath "$INSTDIR"
  RMDir /r "$INSTDIR\app"
  File /r "${STAGE}/*.*"

  ; data lives outside Program Files so it survives upgrades/uninstalls and is writable by normal users
  CreateDirectory "$APPDATA\InventoryPOS"
  CreateDirectory "$APPDATA\InventoryPOS\data"
  nsExec::ExecToLog 'icacls "$APPDATA\InventoryPOS" /grant *S-1-5-32-545:(OI)(CI)M /T /C /Q'
  IfFileExists "$APPDATA\InventoryPOS\config.env" skipconfig 0
    FileOpen $0 "$APPDATA\InventoryPOS\config.env" w
    FileWrite $0 "# Inventory POS settings. Restart Inventory POS after changing anything here.$\r$\n"
    FileWrite $0 "PORT=3000$\r$\n"
    FileWrite $0 "# 127.0.0.1 = reachable from this computer only. Use 0.0.0.0 to let other computers on your network connect$\r$\n"
    FileWrite $0 "# (you may also need to allow the port through Windows Firewall).$\r$\n"
    FileWrite $0 "HOST=127.0.0.1$\r$\n"
    FileClose $0
  skipconfig:

  WriteUninstaller "$INSTDIR\uninstall.exe"

  CreateDirectory "$SMPROGRAMS\Inventory POS"
  CreateShortCut "$SMPROGRAMS\Inventory POS\Inventory POS.lnk" "$SYSDIR\wscript.exe" '"$INSTDIR\launcher\start.vbs"' "$INSTDIR\icon.ico"
  CreateShortCut "$SMPROGRAMS\Inventory POS\Stop Inventory POS.lnk" "$SYSDIR\wscript.exe" '"$INSTDIR\launcher\stop.vbs"' "$INSTDIR\icon.ico"
  CreateShortCut "$SMPROGRAMS\Inventory POS\Reset admin password.lnk" "$INSTDIR\launcher\reset-password.bat" "" "$INSTDIR\icon.ico"
  CreateShortCut "$SMPROGRAMS\Inventory POS\Settings and data folder.lnk" "$APPDATA\InventoryPOS"
  CreateShortCut "$SMPROGRAMS\Inventory POS\Uninstall Inventory POS.lnk" "$INSTDIR\uninstall.exe"

  WriteRegStr HKLM "Software\InventoryPOS" "InstallDir" "$INSTDIR"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\InventoryPOS" "DisplayName" "Inventory POS"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\InventoryPOS" "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\InventoryPOS" "Publisher" "Inventory POS"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\InventoryPOS" "DisplayIcon" "$INSTDIR\icon.ico"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\InventoryPOS" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\InventoryPOS" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\InventoryPOS" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
  WriteRegDWORD HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\InventoryPOS" "NoModify" 1
  WriteRegDWORD HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\InventoryPOS" "NoRepair" 1
SectionEnd

Section "Desktop shortcut" SecDesktop
  SetShellVarContext all
  CreateShortCut "$DESKTOP\Inventory POS.lnk" "$SYSDIR\wscript.exe" '"$INSTDIR\launcher\start.vbs"' "$INSTDIR\icon.ico"
SectionEnd

Section "Allow other computers on my network to connect (opens the port in Windows Firewall)" SecNetwork
  ; sets HOST=0.0.0.0 in config.env and adds a firewall rule for Private/Domain networks only
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\launcher\network-access.ps1" -Mode on'
  Pop $0
  ${If} $0 != 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "Network access could not be configured (code $0). The app will work on this computer only.$\r$\nTo retry later run launcher\network-access.ps1 -Mode on as Administrator."
  ${EndIf}
SectionEnd

Section /o "Start the server automatically when Windows starts" SecAutostart
  SetShellVarContext all
  CreateShortCut "$SMSTARTUP\Inventory POS (background).lnk" "$SYSDIR\wscript.exe" '"$INSTDIR\launcher\start.vbs" /background' "$INSTDIR\icon.ico"
SectionEnd

!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${SecMain} "The Inventory POS server, bundled Node.js runtime and web app."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecDesktop} "Add an Inventory POS shortcut to the desktop."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecNetwork} "Other computers and tablets on your Private/Domain network can open Inventory POS at http://<this-computer>:3000. Untick to keep it on this computer only."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecAutostart} "Start the server in the background at sign-in so it is always ready (e.g. for other computers on your network)."
!insertmacro MUI_FUNCTION_DESCRIPTION_END

Function un.onInit
  SetRegView 64
FunctionEnd

Section "Uninstall"
  SetRegView 64
  SetShellVarContext all
  ExecWait '"$SYSDIR\wscript.exe" "$INSTDIR\launcher\stop.vbs" /quiet'
  Sleep 800

  IfFileExists "$INSTDIR\launcher\network-access.ps1" 0 +2
    nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\launcher\network-access.ps1" -Mode remove'
  Delete "$DESKTOP\Inventory POS.lnk"
  Delete "$SMSTARTUP\Inventory POS (background).lnk"
  RMDir /r "$SMPROGRAMS\Inventory POS"

  ; remove only what we installed (the install folder may be shared if the user chose one)
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\node"
  RMDir /r "$INSTDIR\launcher"
  Delete "$INSTDIR\icon.ico"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"

  MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "Also permanently delete ALL business data (products, sales, customers, settings and the database)?$\r$\n$\r$\nChoose No to keep it so a future installation can pick up where you left off." /SD IDNO IDNO keepdata
    RMDir /r "$APPDATA\InventoryPOS"
  keepdata:

  DeleteRegKey HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall\InventoryPOS"
  DeleteRegKey HKLM "Software\InventoryPOS"
SectionEnd
