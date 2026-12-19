# aderugy-desktop — notes for Claude

Windows companion app: tray + window (Wails v2, WebView2), a local HTTP bridge to
PioSOLVER and PokerTracker 4, and an MCP server (`--mcp`). README.md here is the full
manual; read its Layout and Build and test sections first.

## Commands (from this folder)

```bash
(cd internal/desktop/frontend && npm ci && npm test && npm run build)   # window pages
go vet ./... && GOOS=windows go vet -tags desktop,production ./...
go test ./...                    # bridge tests replay real solver transcripts; need python3
go run ./cmd/devwindow           # pages + API on http://127.0.0.1:5180, any OS
```

`go.mod` asks for Go 1.26: the toolchain downloads it on first use. CI fails when
`go mod tidy` changes go.mod / go.sum, so run it after touching imports.

## Windows-only traps

- The exe is cross-built on Linux. A crash at start only shows on Windows: the
  "Starts on Windows" CI job runs it; never merge with that job red.
- **Never import `github.com/wailsapp/go-webview2/pkg/webview2`**: it panics at package
  init (v1.0.42, reverted in PR 116). Popout windows talk to WebView2 through our own COM
  calls (`internal/desktop/popout_com_windows.go`).
- Wails v2 is single-window: the Groups and Spread windows are `window.open` popups
  rendered through a React portal (`frontend/src/popout.tsx`), with styles copied as text.
- Behaviour you cannot run here (WebView2, tray, PioSOLVER, PT4) must be named as
  untested in the pull request.

## Frontend

- `internal/desktop/frontend/` (Vite + React + Tailwind) imports the site's `src/` as `@/`.
  Shared components (`src/components/poker/RunoutReport.tsx`, `src/lib/solver/`) affect the
  site too.
- `src/pages/Pio.tsx` is very large: read the part you need (search for the component)
  rather than the whole file.
- Merging to `main` publishes a release that installed apps update to: see the root
  CLAUDE.md.
