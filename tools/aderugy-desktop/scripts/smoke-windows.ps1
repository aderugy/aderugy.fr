# Starts aderugy-desktop.exe in MCP mode with an empty stdin: it must get
# through package init and main, and exit 0 when stdin closes. A panic before
# main (no window, no log on a user's PC) shows up here, with its stderr.
param([Parameter(Mandatory)] [string] $Exe)
$ErrorActionPreference = 'Stop'
$dir = Join-Path ([IO.Path]::GetTempPath()) "aderugy-smoke-$PID"
New-Item -ItemType Directory -Force $dir | Out-Null
$in = Join-Path $dir 'stdin.txt'
[IO.File]::WriteAllText($in, '')
$p = Start-Process -FilePath (Resolve-Path $Exe) -ArgumentList '-mcp' -NoNewWindow -PassThru `
  -RedirectStandardInput $in -RedirectStandardOutput (Join-Path $dir 'out.txt') -RedirectStandardError (Join-Path $dir 'err.txt')
$null = $p.Handle # so ExitCode is kept
if (-not $p.WaitForExit(60000)) { $p.Kill(); Get-Content (Join-Path $dir 'err.txt'); throw 'aderugy-desktop.exe -mcp did not exit within 60 s' }
Get-Content (Join-Path $dir 'err.txt')
if ($p.ExitCode -ne 0) { throw "aderugy-desktop.exe -mcp exited with $($p.ExitCode)" }
Write-Host 'aderugy-desktop.exe starts'
