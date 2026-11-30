package bridge

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// AppHandler serves the PioBridge window (internal/desktop). It is never on
// the network: the webview reaches it in-process through Wails's asset
// server, so it needs none of the guards of Handler (Host, Origin, CORS,
// token). On top of the site's API it has the window's own endpoints:
//
//	GET  /api/status        state, recent requests, log, PT4, update
//	GET  /app/config        settings, version, data folder
//	POST /app/config        save settings (JSON Config)
//	POST /app/restart       stop the solver (it restarts on the next request)
//	POST /app/update        check for an update now
//	GET  /app/ranges        the imported ranges file (404 when none)
//	PUT  /app/ranges        replace it (body: the file as is)
//	DELETE /app/ranges      remove it
func (a *App) AppHandler() http.Handler {
	mux := http.NewServeMux()
	a.apiRoutes(mux)
	mux.HandleFunc("GET /api/status", a.statusJSON)
	mux.HandleFunc("GET /app/config", a.appConfig)
	mux.HandleFunc("POST /app/config", a.appSaveConfig)
	mux.HandleFunc("POST /app/restart", a.appRestart)
	mux.HandleFunc("POST /app/update", a.appUpdate)
	mux.HandleFunc("GET /app/ranges", a.appRanges)
	mux.HandleFunc("PUT /app/ranges", a.appSaveRanges)
	mux.HandleFunc("DELETE /app/ranges", a.appDeleteRanges)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t0 := time.Now()
		sw := &statusWriter{ResponseWriter: w, status: 200}
		mux.ServeHTTP(sw, r)
		if strings.HasPrefix(r.URL.Path, "/api/status") || strings.HasPrefix(r.URL.Path, "/app/") {
			return // the window's own plumbing, not bridge use
		}
		path := r.URL.RequestURI()
		if u, err := url.QueryUnescape(path); err == nil {
			path = u
		}
		a.record(ReqLog{Time: t0, Method: r.Method, Path: path, App: true,
			Status: sw.status, Duration: time.Since(t0).Milliseconds()})
	})
}

// noOrigin: requests from local programs only (browsers send an Origin on
// every cross-site POST).
func (a *App) noOrigin(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Origin") != "" || r.Header.Get("Sec-Fetch-Site") != "" {
			writeErr(w, http.StatusForbidden, "local_only", "Only PioBridge itself can use this")
			return
		}
		next(w, r)
	}
}

func (a *App) showWindow(w http.ResponseWriter, r *http.Request) {
	if a.show == nil {
		writeErr(w, http.StatusNotFound, "no_window", "This PioBridge has no window")
		return
	}
	a.show()
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// ShowRunning asks the PioBridge already running on port to show its window.
func ShowRunning(port int) error {
	u := "http://127.0.0.1:" + strconv.Itoa(port) + "/app/show"
	c := &http.Client{Timeout: 3 * time.Second}
	res, err := c.Post(u, "application/json", strings.NewReader("{}"))
	if err != nil {
		return err
	}
	res.Body.Close()
	if res.StatusCode != 200 {
		return errors.New("PioBridge answered " + res.Status)
	}
	return nil
}

type appConfigBody struct {
	Version    string `json:"version"`
	Config     Config `json:"config"`
	ConfigPath string `json:"configPath"`
	DataDir    string `json:"dataDir"`
	// Port the bridge listens on now (the config's may need a restart).
	ListenPort int `json:"listenPort"`
}

func (a *App) appConfig(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, appConfigBody{
		Version:    a.Version,
		Config:     a.Config(),
		ConfigPath: a.cfgPath,
		DataDir:    DataDir(),
		ListenPort: portNum(a.addr),
	})
}

func (a *App) appSaveConfig(w http.ResponseWriter, r *http.Request) {
	var c Config
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&c); err != nil {
		writeErr(w, http.StatusBadRequest, "bad_json", "Settings: "+err.Error())
		return
	}
	trimmed := c.AllowedOrigins[:0]
	for _, o := range c.AllowedOrigins {
		if o = strings.TrimSpace(o); o != "" {
			trimmed = append(trimmed, o)
		}
	}
	c.AllowedOrigins = trimmed
	c.PioPath = strings.TrimSpace(c.PioPath)
	c.SolvesDir = strings.TrimSpace(c.SolvesDir)
	c.PT4 = strings.TrimSpace(c.PT4)
	note, err := a.SaveConfig(c)
	if err != nil {
		writeErr(w, http.StatusUnprocessableEntity, "invalid_settings", err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"message": note, "config": a.Config()})
}

func (a *App) appRestart(w http.ResponseWriter, r *http.Request) {
	go a.m.Stop("restart from the window")
	writeJSON(w, 200, map[string]string{"message": "Solver stopped; it restarts on the next request."})
}

func (a *App) appUpdate(w http.ResponseWriter, r *http.Request) {
	msg := "Checking for updates… a newer version installs right away and PioBridge restarts."
	if !a.CheckNow() {
		msg = "Can't check now (a local build, or a check is already running)."
	}
	writeJSON(w, 200, map[string]string{"message": msg})
}

/* ---------------------------------------------------------------- ranges */

// RangesPath: the ranges file imported in the window, kept as is (the window
// parses it).
func RangesPath() string { return filepath.Join(DataDir(), "ranges.json") }

const maxRanges = 64 << 20

func (a *App) appRanges(w http.ResponseWriter, r *http.Request) {
	b, err := os.ReadFile(RangesPath())
	if errors.Is(err, os.ErrNotExist) {
		writeErr(w, http.StatusNotFound, "no_ranges", "No ranges file imported yet")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "read_failed", err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(b)
}

func (a *App) appSaveRanges(w http.ResponseWriter, r *http.Request) {
	b, err := io.ReadAll(io.LimitReader(r.Body, maxRanges+1))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "read_failed", err.Error())
		return
	}
	if len(b) > maxRanges {
		writeErr(w, http.StatusRequestEntityTooLarge, "too_large", "The ranges file is over 64 MB")
		return
	}
	path := RangesPath()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		writeErr(w, http.StatusInternalServerError, "write_failed", err.Error())
		return
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		writeErr(w, http.StatusInternalServerError, "write_failed", err.Error())
		return
	}
	if err := os.Rename(tmp, path); err != nil {
		writeErr(w, http.StatusInternalServerError, "write_failed", err.Error())
		return
	}
	a.Logf("ranges: imported %d bytes", len(b))
	writeJSON(w, 200, map[string]int{"bytes": len(b)})
}

func (a *App) appDeleteRanges(w http.ResponseWriter, r *http.Request) {
	if err := os.Remove(RangesPath()); err != nil && !errors.Is(err, os.ErrNotExist) {
		writeErr(w, http.StatusInternalServerError, "delete_failed", err.Error())
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

func portNum(addr string) int {
	n, _ := strconv.Atoi(portOf(addr))
	return n
}
