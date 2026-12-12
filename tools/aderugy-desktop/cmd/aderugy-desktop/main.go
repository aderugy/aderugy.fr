// aderugy-desktop: the poker desktop app (HUD, odds, ranges) and the local bridge
// between aderugy.fr and PioSOLVER / PokerTracker 4.
// Windows: a window and a tray icon (no console). Elsewhere: headless, for
// tests with a fake solver.
package main

import (
	"context"
	"flag"
	"io"
	"log"
	"os"
	"path/filepath"
	"strconv"

	"aderugy.fr/aderugy-desktop/internal/bridge"
	"aderugy.fr/aderugy-desktop/internal/mcp"
)

// version is set at release time: -ldflags "-X main.version=X.Y.Z".
// "dev" builds never update themselves.
var version = "dev"

func main() {
	cfgPath := flag.String("config", bridge.DefaultConfigPath(), "config file")
	// Set by "Start with Windows": no window, only the tray icon.
	background := flag.Bool("background", false, "start in the tray, without the window")
	// Started by Claude Desktop / Claude Code: an MCP server on stdin/stdout
	// that relays to the aderugy-desktop already running (internal/mcp).
	mcpMode := flag.Bool("mcp", false, "serve MCP on stdio for Claude (relays to the running aderugy-desktop)")
	flag.Parse()

	if *mcpMode {
		os.Exit(serveMCP(*cfgPath))
	}
	removeOldExes()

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

// serveMCP runs the MCP server until Claude closes stdin. stdout carries the
// protocol only; the log goes to stderr (Claude keeps it in its MCP logs) and
// to mcp.log, never to bridge.log, which the running app owns and rotates.
func serveMCP(cfgPath string) int {
	logPath := filepath.Join(bridge.DataDir(), "mcp.log")
	_ = os.MkdirAll(filepath.Dir(logPath), 0o755)
	rotate(logPath, 2<<20)
	out := io.Writer(os.Stderr)
	if f, err := os.OpenFile(logPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644); err == nil {
		defer f.Close()
		out = io.MultiWriter(f, os.Stderr)
	}
	log.SetOutput(out)
	log.SetFlags(log.LstdFlags)
	log.SetPrefix("[mcp] ")

	// Only the port is needed: a config the app would reject still has one.
	cfg, err := bridge.LoadConfig(cfgPath)
	if err != nil {
		log.Printf("config: %v", err)
	}
	if cfg.Port == 0 {
		cfg.Port = bridge.DefaultConfig().Port
	}
	base := "http://127.0.0.1:" + strconv.Itoa(cfg.Port)
	log.Printf("aderugy-desktop %s MCP server, relaying to %s", version, base)
	tools := mcp.NewTools(base)
	tools.Version = version
	s := &mcp.Server{Version: version, Tools: tools, Logf: log.Printf}
	if err := s.Serve(context.Background(), os.Stdin, os.Stdout); err != nil {
		log.Printf("stopped: %v", err)
		return 1
	}
	log.Printf("stdin closed, bye")
	return 0
}

// removeOldExes deletes what an update moved aside (aderugy-desktop.exe.old-*:
// the installer renames the exe it replaces, which an MCP server started by
// Claude may still be running from). Still in use → left for next time.
func removeOldExes() {
	exe, err := os.Executable()
	if err != nil {
		return
	}
	old, _ := filepath.Glob(filepath.Join(filepath.Dir(exe), filepath.Base(exe)+".old-*"))
	for _, f := range old {
		_ = os.Remove(f)
	}
}

// rotate keeps one previous log when the current one grows past max bytes.
func rotate(path string, max int64) {
	if st, err := os.Stat(path); err == nil && st.Size() > max {
		_ = os.Rename(path, path+".1")
	}
}
