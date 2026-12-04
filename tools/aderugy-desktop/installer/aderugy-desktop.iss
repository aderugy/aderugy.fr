; aderugy-desktop installer (Inno Setup 6). Per-user: no admin rights, no UAC prompt.
; aderugy-desktop is a window (HUD, odds, ranges, settings) with a tray icon; it
; needs the WebView2 runtime, which Windows 10 and 11 ship with.
;
; Built by .github/workflows/aderugy-desktop-release.yml:
;   ISCC.exe /DAppVersion=0.2.0 installer\aderugy-desktop.iss
; from tools\aderugy-desktop, after dist\aderugy-desktop.exe exists.
;
; The same installer is what the bridge's auto-update runs, silently
; (/VERYSILENT /SUPPRESSMSGBOXES /NORESTART): it waits for the running bridge to
; exit, replaces the exe and starts it again. Settings in %APPDATA%\aderugy-desktop
; are never touched, by install, update or uninstall.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif

; Must match winutil.SingleInstance("aderugy-desktop").
#define BridgeMutex "Local\aderugy-desktop"

; The app was called PioBridge up to 0.4.x, with its own installer (this AppId)
; and exe. Setup removes it (it would hold port 7878); its settings in
; %APPDATA%\PioBridge are imported by the app on its first start.
#define LegacyAppId "{48A34368-73F3-46AE-9E42-9293A082BDBF}"
#define LegacyExe "PioBridge.exe"

[Setup]
AppId={{F045B791-DED6-4C33-9B71-8834D3240037}
AppName=aderugy-desktop
AppVersion={#AppVersion}
AppVerName=aderugy-desktop {#AppVersion}
AppPublisher=Arthur de Rugy
AppPublisherURL=https://aderugy.fr
AppSupportURL=https://github.com/aderugy/aderugy.fr/tree/main/tools/aderugy-desktop
VersionInfoVersion={#AppVersion}
DefaultDirName={localappdata}\Programs\aderugy-desktop
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\dist
OutputBaseFilename=aderugy-desktop-Setup-{#AppVersion}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName=aderugy-desktop
UninstallDisplayIcon={app}\aderugy-desktop.exe
SetupIconFile=..\cmd\aderugy-desktop\app.ico
; We close the bridge ourselves (InitializeSetup below).
CloseApplications=no
RestartApplications=no
SetupMutex=aderugy-desktop-Setup

[Tasks]
Name: autostart; Description: "Start aderugy-desktop with Windows"

[Files]
Source: "..\dist\aderugy-desktop.exe"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\aderugy-desktop"; Filename: "{app}\aderugy-desktop.exe"

[Registry]
; Same value the tray's "Start with Windows" writes (winutil.SetAutostart).
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "aderugy-desktop"; ValueData: """{app}\aderugy-desktop.exe"" --background"; Tasks: autostart
; Removed on uninstall whether it came from the task or from the tray.
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: none; ValueName: "aderugy-desktop"; Flags: uninsdeletevalue

[Run]
Filename: "{app}\aderugy-desktop.exe"; Description: "Start aderugy-desktop now"; Flags: nowait postinstall skipifsilent
; Silent install = an auto-update: start the new version straight away, in
; the tray unless the window was open (the bridge passes /PioArgs=…).
Filename: "{app}\aderugy-desktop.exe"; Parameters: "{param:PioArgs|--background}"; Flags: nowait; Check: WizardSilent

[UninstallDelete]
; Exes moved aside by an update (MoveOldExeAside below).
Type: files; Name: "{app}\aderugy-desktop.exe.old-*"

[UninstallRun]
Filename: "{sys}\taskkill.exe"; Parameters: "/IM aderugy-desktop.exe /F"; Flags: runhidden; RunOnceId: "StopBridge"

[Code]
function BridgeRunning(): Boolean;
begin
  Result := CheckForMutexes('{#BridgeMutex}');
end;

procedure StopBridge();
var
  Code, I: Integer;
begin
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/IM aderugy-desktop.exe /F', '', SW_HIDE, ewWaitUntilTerminated, Code);
  I := 0;
  while BridgeRunning() and (I < 20) do
  begin
    Sleep(250);
    I := I + 1;
  end;
end;

{ Quits PioBridge (installed or portable) and runs its uninstaller, silently. }
procedure RemoveLegacyPioBridge();
var
  Key, Uninstaller: String;
  Code: Integer;
begin
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/IM {#LegacyExe} /F', '', SW_HIDE, ewWaitUntilTerminated, Code);
  Key := 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{#LegacyAppId}_is1';
  if RegQueryStringValue(HKCU, Key, 'UninstallString', Uninstaller) then
  begin
    Uninstaller := RemoveQuotes(Uninstaller);
    if FileExists(Uninstaller) then
      Exec(Uninstaller, '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART', '', SW_HIDE, ewWaitUntilTerminated, Code);
  end;
end;

{ Claude Desktop may be running "aderugy-desktop.exe --mcp" (the MCP server,
  which holds no mutex), so the exe can still be in use after the bridge has
  quit. Windows lets a running exe be renamed but not overwritten: move it
  aside, so the new one can be copied in. The app deletes the leftovers
  (aderugy-desktop.exe.old-*) when it starts. }
procedure MoveOldExeAside();
var
  Exe: String;
begin
  Exe := ExpandConstant('{app}\aderugy-desktop.exe');
  if FileExists(Exe) then
    if not RenameFile(Exe, Exe + '.old-' + GetDateTimeString('yyyymmddhhnnss', #0, #0)) then
      Log('Could not move the old exe aside: ' + Exe);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  RemoveLegacyPioBridge();
  MoveOldExeAside();
  Result := '';
end;

function InitializeSetup(): Boolean;
var
  I: Integer;
begin
  Result := True;
  if WizardSilent() then
  begin
    { Auto-update: the bridge quits right after starting us. Give it 15 s. }
    I := 0;
    while BridgeRunning() and (I < 60) do
    begin
      Sleep(250);
      I := I + 1;
    end;
    if BridgeRunning() then
      StopBridge();
  end
  else if BridgeRunning() then
  begin
    if MsgBox('aderugy-desktop is running. Setup will close it (PioSOLVER too, if it is open through the bridge) and start the new version afterwards.',
              mbConfirmation, MB_OKCANCEL) = IDOK then
      StopBridge()
    else
      Result := False;
  end;
end;
