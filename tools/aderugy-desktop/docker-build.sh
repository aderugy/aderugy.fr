#!/bin/sh
# Runs inside the golang:1.26 container (build.sh / build.ps1), after the
# window's pages are built (internal/desktop/frontend/dist): tidy, vet,
# test, then the two Windows executables in dist/. Kept in a file so no shell
# quoting has to survive PowerShell's argument passing.
# VERSION=X.Y.Z stamps a release build; without it the exe is "dev" and never
# updates itself (releases are built by .github/workflows/aderugy-desktop-release.yml).
set -e
VERSION="${VERSION:-dev}"
go mod tidy
go vet ./...
GOOS=windows go vet -tags desktop,production ./...
go test ./...
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -tags desktop,production -ldflags "-s -w -H windowsgui -X main.version=$VERSION" -o dist/aderugy-desktop.exe ./cmd/aderugy-desktop
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o dist/PioProbe.exe ./cmd/probe
ls -la dist
