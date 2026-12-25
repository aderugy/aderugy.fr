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
(cd internal/desktop/frontend && npm run shots)   # screenshots on a fake bridge → shots/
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
- **Look at what you change.** `npm run shots` (or `npm run shots -- pio spread`) builds the
  real pages against `mock/bridge.ts`, a fake bridge with generated solver data and sample
  ranges, and saves PNGs of Pio, Spread, Ranges, Odds, Converter and Settings in `shots/`
  (git-ignored). Read them before and after a UI change, and share the relevant ones with
  Arthur with the pull request. CI keeps them as the `aderugy-desktop-shots` artifact.
  `SHOTS_THEME=light` for the light theme; `npm run mock` serves the mockup to click around.
- When the window calls a new endpoint, or the bridge's answers change shape, update
  `mock/bridge.ts` in the same pull request, or the shots break.
- The Pio page is split by area: `src/pages/Pio.tsx` (page, save loading, `SaveView`) and
  `src/pages/pio/`: `common` (storage keys, `Ctx`, shared types), `files` (saves drawer),
  `tree` (line bar), `runouts` (turn/river reports, Groups window, card deal), `view`
  (grid modes, aggregation, totals), `Decision` (the study screen), `grid` (hand grid, spot
  info, action cards), `sideTabs` (Hands, Summary, Filters, Notes), `Breakdown`, `ranges`
  (Ranges tab and curves). Read only the module you change. `PioSpread.tsx` is still large.
- The Trainer page (`src/pages/Trainer.tsx`, `TrainerDrill.tsx`, groups and results in `src/pioTrainer.ts`, hands played by the site's `src/lib/trainer/pioHand.ts`, saves cut down for the phone by `src/lib/trainer/savedTree.ts` and sent from `src/pages/TrainerPhone.tsx`, requests through `src/solverQueue.ts`, tagged spots in `src/trainerTags.ts`) builds the site's `Hand`
  (`src/lib/trainer/play.ts`) and shares `src/components/poker/trainer/` (`parts.tsx`, `PokerTable`) with the site.
- Merging to `main` publishes a release that installed apps update to: see the root
  CLAUDE.md.
