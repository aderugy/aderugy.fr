; PioBridge installer (Inno Setup 6). Per-user: no admin rights, no UAC prompt.
; PioBridge is a window (HUD, odds, ranges, settings) with a tray icon; it
; needs the WebView2 runtime, which Windows 10 and 11 ship with.
;
; Built by .github/workflows/piobridge-release.yml:
;   ISCC.exe /DAppVersion=0.2.0 installer\PioBridge.iss
; from tools\pio-bridge, after dist\PioBridge.exe exists.
;
; The same installer is what the bridge's auto-update runs, silently
; (/VERYSILENT /SUPPRESSMSGBOXES /NORESTART): it waits for the running bridge to
; exit, replaces the exe and starts it again. Settings in %APPDATA%\PioBridge
; are never touched, by install, update or uninstall.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif

; Must match winutil.SingleInstance("aderugy-PioBridge").
#define BridgeMutex "Local\aderugy-PioBridge"

[Setup]
AppId={{48A34368-73F3-46AE-9E42-9293A082BDBF}
AppName=PioBridge
AppVersion={#AppVersion}
AppVerName=PioBridge {#AppVersion}
AppPublisher=Arthur de Rugy
AppPublisherURL=https://aderugy.fr
AppSupportURL=https://github.com/aderugy/aderugy.fr/tree/main/tools/pio-bridge
VersionInfoVersion={#AppVersion}
DefaultDirName={localappdata}\Programs\PioBridge
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\dist
OutputBaseFilename=PioBridge-Setup-{#AppVersion}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName=PioBridge
UninstallDisplayIcon={app}\PioBridge.exe
; We close the bridge ourselves (InitializeSetup below).
CloseApplications=no
RestartApplications=no
SetupMutex=aderugy-PioBridge-Setup

[Tasks]
Name: autostart; Description: "Start PioBridge with Windows"

[Files]
Source: "..\dist\PioBridge.exe"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\PioBridge"; Filename: "{app}\PioBridge.exe"

[Registry]
; Same value the tray's "Start with Windows" writes (winutil.SetAutostart).
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "PioBridge"; ValueData: """{app}\PioBridge.exe"" --background"; Tasks: autostart
; Removed on uninstall whether it came from the task or from the tray.
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: none; ValueName: "PioBridge"; Flags: uninsdeletevalue

[Run]
Filename: "{app}\PioBridge.exe"; Description: "Start PioBridge now"; Flags: nowait postinstall skipifsilent
; Silent install = an auto-update: start the new version straight away, in
; the tray unless the window was open (the bridge passes /PioArgs=…).
Filename: "{app}\PioBridge.exe"; Parameters: "{param:PioArgs|--background}"; Flags: nowait; Check: WizardSilent

[UninstallRun]
Filename: "{sys}\taskkill.exe"; Parameters: "/IM PioBridge.exe /F"; Flags: runhidden; RunOnceId: "StopBridge"

[Code]
function BridgeRunning(): Boolean;
begin
  Result := CheckForMutexes('{#BridgeMutex}');
end;

procedure StopBridge();
var
  Code, I: Integer;
begin
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/IM PioBridge.exe /F', '', SW_HIDE, ewWaitUntilTerminated, Code);
  I := 0;
  while BridgeRunning() and (I < 20) do
  begin
    Sleep(250);
    I := I + 1;
  end;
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
    if MsgBox('PioBridge is running. Setup will close it (PioSOLVER too, if it is open through the bridge) and start the new version afterwards.',
              mbConfirmation, MB_OKCANCEL) = IDOK then
      StopBridge()
    else
      Result := False;
  end;
end;
