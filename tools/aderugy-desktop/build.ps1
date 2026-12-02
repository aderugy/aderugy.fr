# Builds dist\aderugy-desktop.exe and dist\PioProbe.exe with Docker (no Go or Node install needed).
# The steps are in docker-build.sh: Windows PowerShell 5 drops the inner quotes
# of a long `sh -c '…'` argument (-ldflags "-s -w …" got cut, "no Go files in /src").
# The window's pages use the site's components (..\..\src), so the whole repo is mounted.
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
$repo = (Resolve-Path "..\..").Path
docker run --rm -v "${repo}:/repo" -w /repo/tools/aderugy-desktop/internal/desktop/frontend node:22 sh -c "npm ci && npm run build"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
docker run --rm -v "${repo}:/repo" -w /repo/tools/aderugy-desktop golang:1.26 sh docker-build.sh
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
