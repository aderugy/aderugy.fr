//go:build windows

// Package desktop is the aderugy-desktop window: a Wails (WebView2) app whose pages
// (HUD, odds, ranges, settings) are the React app in ./frontend, with the
// tray icon beside it. The bridge's HTTP server for aderugy.fr keeps running
// on 127.0.0.1 as before; the window doesn't go through it but through
// App.AppHandler, in-process.
package desktop

import (
	"context"
	"embed"
	"io/fs"
	"net/http"
	"path/filepath"
	"sync"
	"sync/atomic"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/windows"
	"github.com/wailsapp/wails/v2/pkg/runtime"

	"aderugy.fr/aderugy-desktop/internal/bridge"
	"aderugy.fr/aderugy-desktop/internal/tray"
	"aderugy.fr/aderugy-desktop/internal/winutil"
)

//go:embed all:frontend/dist
var dist embed.FS

// Run opens the window (or only the tray icon when background) and blocks
// until the app quits. The bridge must already be listening.
func Run(app *bridge.App, background bool) error {
	assets, err := fs.Sub(dist, "frontend/dist")
	if err != nil {
		return err
	}

	var (
		ctx      context.Context
		ready    = make(chan struct{})
		visible  atomic.Bool
		quitting atomic.Bool
		quitOnce sync.Once
	)
	visible.Store(!background)

	show := func() {
		<-ready
		runtime.WindowShow(ctx)
		runtime.WindowUnminimise(ctx)
		visible.Store(true)
	}
	// The window's own close button (the title bar is drawn by the page):
	// hidden in the tray, like the system close.
	hide := func() {
		<-ready
		runtime.WindowHide(ctx)
		visible.Store(false)
	}
	quit := func() {
		quitOnce.Do(func() {
			quitting.Store(true)
			<-ready
			runtime.Quit(ctx)
		})
	}

	app.SetWindow(func() { go show() }, visible.Load)
	// A link to a hand (bridge/replay.go): the page goes and takes it.
	app.SetReplay(func() {
		go func() {
			<-ready
			runtime.EventsEmit(ctx, "replay")
		}()
	})
	app.SetOpener(winutil.OpenURL) // signing in to aderugy.fr happens in the browser
	app.SetInstaller(func(installer string) error {
		logPath := filepath.Join(bridge.DataDir(), "update-install.log")
		if err := winutil.RunInstaller(installer, logPath, visible.Load()); err != nil {
			return err
		}
		// The installer waits for this process to exit (its mutex), replaces
		// the exe and starts it again.
		go quit()
		return nil
	})
	app.StartUpdater()

	go tray.Run(app, tray.Window{Show: func() { go show() }, Quit: func() { go quit() }})

	return wails.Run(&options.App{
		Title:     "aderugy-desktop",
		Width:     1280,
		Height:    820,
		MinWidth:  720,
		MinHeight: 480,
		// No system title bar: the page draws its own (logo, Play/Study, pages,
		// status, window buttons) in one 40 px bar. Windows keeps the resize
		// borders, snapping and the shadow.
		Frameless: true,
		// Started with Windows: tray only, the window opens from the icon.
		StartHidden: background,
		AssetServer: &assetserver.Options{
			Assets:  assets,
			Handler: extraRoutes(app, hide),
		},
		BackgroundColour: &options.RGBA{R: 17, G: 17, B: 16, A: 255},
		OnStartup: func(c context.Context) {
			ctx = c
			close(ready)
		},
		// Second windows (Groups, Spread) in a plain window of ours, without
		// WebView2's popup address bar (popout_windows.go).
		OnDomReady: func(c context.Context) { installPopouts(c, app.Logf) },
		// Closing the window hides it in the tray; Quit (tray menu) really quits.
		OnBeforeClose: func(c context.Context) bool {
			if quitting.Load() {
				return false
			}
			runtime.WindowHide(c)
			visible.Store(false)
			return true
		},
		OnShutdown: func(context.Context) {
			app.Shutdown()
			tray.Quit()
		},
		Windows: &windows.Options{
			WebviewUserDataPath: filepath.Join(bridge.DataDir(), "webview"),
			Theme:               windows.SystemDefault,
		},
	})
}

// extraRoutes: the window's Windows-only endpoints, then the bridge's.
//
//	GET  /app/autostart        {"on": bool}
//	POST /app/autostart        {"on": bool}
//	POST /app/open-solves      open the solves folder in Explorer
//	POST /app/open-data        open %APPDATA%\aderugy-desktop
//	POST /app/window/hide      the title bar's close button: hide in the tray
func extraRoutes(app *bridge.App, hide func()) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /app/window/hide", func(w http.ResponseWriter, r *http.Request) {
		go hide()
		writeJSON(w, 200, map[string]bool{"ok": true})
	})
	mux.HandleFunc("GET /app/autostart", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]bool{"on": winutil.AutostartEnabled(tray.AppName)})
	})
	mux.HandleFunc("POST /app/autostart", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			On bool `json:"on"`
		}
		if err := decode(r, &body); err != nil {
			writeJSON(w, 400, map[string]string{"error": "bad_json", "message": err.Error()})
			return
		}
		if err := winutil.SetAutostart(tray.AppName, body.On); err != nil {
			writeJSON(w, 500, map[string]string{"error": "autostart", "message": err.Error()})
			return
		}
		app.Logf("start with Windows: %v", body.On)
		writeJSON(w, 200, map[string]bool{"on": winutil.AutostartEnabled(tray.AppName)})
	})
	mux.HandleFunc("POST /app/open-solves", func(w http.ResponseWriter, r *http.Request) {
		_ = winutil.OpenFolder(app.Config().SolvesDir)
		writeJSON(w, 200, map[string]bool{"ok": true})
	})
	mux.HandleFunc("POST /app/open-data", func(w http.ResponseWriter, r *http.Request) {
		_ = winutil.OpenFolder(bridge.DataDir())
		writeJSON(w, 200, map[string]bool{"ok": true})
	})
	mux.Handle("/", app.AppHandler())
	return mux
}
