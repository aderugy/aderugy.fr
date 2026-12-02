#!/bin/sh
# Builds dist/aderugy-desktop.exe and dist/PioProbe.exe with Docker (no Go or Node install needed).
# From Git Bash / WSL:  ./build.sh      From PowerShell: .\build.ps1
# The window's pages use the site's components (../../src), so the whole repo is mounted.
set -e
cd "$(dirname "$0")"
REPO="$(cd ../.. && pwd)"
docker run --rm -v "$REPO":/repo -w /repo/tools/aderugy-desktop/internal/desktop/frontend node:22 sh -c "npm ci && npm run build"
docker run --rm -v "$REPO":/repo -w /repo/tools/aderugy-desktop golang:1.26 sh docker-build.sh
