// aderugy-desktop: the poker desktop app (HUD, odds, ranges) and the local bridge
// between aderugy.fr and PioSOLVER / PokerTracker 4.
// Windows: a window and a tray icon (no console). Elsewhere: headless, for
// tests with a fake solver.
package main

import (
	"flag"
	"io"
	"log"
	"os"
	"path/filepath"

	"aderugy.fr/aderugy-desktop/internal/bridge"
)

// version is set at release time: -ldflags "-X main.version=X.Y.Z".
// "dev" builds never update themselves.
var version = "dev"

func main() {
	cfgPath := flag.String("config", bridge.DefaultConfigPath(), "config file")
	// Set by "Start with Windows": no window, only the tray icon.
	background := flag.Bool("background", false, "start in the tray, without the window")
	flag.Parse()

	imported, importErr := bridge.ImportLegacySettings()
	logPath := filepath.Join(bridge.DataDir(), "bridge.log")
	_ = os.MkdirAll(filepath.Dir(logPath), 0o755)
	rotate(logPath, 5<<20)
	if f, err := os.OpenFile(logPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644); err == nil {
		log.SetOutput(io.MultiWriter(f, os.Stderr))
	}
	log.SetFlags(log.LstdFlags)

	cfg, err := bridge.LoadConfig(*cfgPath)
	app := bridge.NewApp(cfg, *cfgPath, version)
	if err != nil {
		app.Logf("config: %v (using defaults where needed)", err)
	}
	if len(imported) > 0 {
		app.Logf("settings imported from PioBridge: %v", imported)
	}
	if importErr != nil {
		app.Logf("importing PioBridge settings: %v", importErr)
	}
	run(app, *background)
}

// rotate keeps one previous log when the current one grows past max bytes.
func rotate(path string, max int64) {
	if st, err := os.Stat(path); err == nil && st.Size() > max {
		_ = os.Rename(path, path+".1")
	}
}
