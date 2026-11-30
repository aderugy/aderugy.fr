package bridge

import (
	"encoding/json"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A bare App (no solver needed): config in a temp dir, data dir too.
func newWindowApp(t *testing.T) *App {
	t.Helper()
	t.Setenv("APPDATA", t.TempDir())         // Windows
	t.Setenv("XDG_CONFIG_HOME", t.TempDir()) // elsewhere
	t.Setenv("HOME", t.TempDir())            // macOS
	cfg := DefaultConfig()
	cfg.PT4 = ""
	a := NewApp(cfg, filepath.Join(t.TempDir(), "config.json"), "test")
	t.Cleanup(a.Shutdown)
	return a
}

func appDo(t *testing.T, a *App, method, path, body string) (int, map[string]any) {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Host = "wails.localhost"
	req.Header.Set("Origin", "http://wails.localhost")
	rec := httptest.NewRecorder()
	a.AppHandler().ServeHTTP(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

func TestAppHandlerConfig(t *testing.T) {
	a := newWindowApp(t)
	code, body := appDo(t, a, "GET", "/app/config", "")
	if code != 200 || body["version"] != "test" {
		t.Fatalf("GET /app/config: %d %v", code, body)
	}

	c := a.Config()
	c.IdleMinutes = 42
	c.AllowedOrigins = []string{" https://aderugy.fr ", "", "https://app.aderugy.fr"}
	b, _ := json.Marshal(c)
	code, body = appDo(t, a, "POST", "/app/config", string(b))
	if code != 200 {
		t.Fatalf("POST /app/config: %d %v", code, body)
	}
	got := a.Config()
	if got.IdleMinutes != 42 || len(got.AllowedOrigins) != 2 || got.AllowedOrigins[0] != "https://aderugy.fr" {
		t.Fatalf("config not applied: %+v", got)
	}

	c.Port = 80
	b, _ = json.Marshal(c)
	if code, _ = appDo(t, a, "POST", "/app/config", string(b)); code != 422 {
		t.Fatalf("invalid port accepted: %d", code)
	}
}

func TestAppHandlerRanges(t *testing.T) {
	a := newWindowApp(t)
	if code, _ := appDo(t, a, "GET", "/app/ranges", ""); code != 404 {
		t.Fatalf("no ranges yet: want 404, got %d", code)
	}
	if code, _ := appDo(t, a, "PUT", "/app/ranges", `{"x":1}`); code != 200 {
		t.Fatalf("PUT: %d", code)
	}
	req := httptest.NewRequest("GET", "/app/ranges", nil)
	rec := httptest.NewRecorder()
	a.AppHandler().ServeHTTP(rec, req)
	if rec.Code != 200 || rec.Body.String() != `{"x":1}` {
		t.Fatalf("GET: %d %q", rec.Code, rec.Body.String())
	}
	if code, _ := appDo(t, a, "DELETE", "/app/ranges", ""); code != 200 {
		t.Fatalf("DELETE: %d", code)
	}
}

// The window's requests don't hold back an update while it is hidden.
func TestWindowRequestsAndQuiet(t *testing.T) {
	a := newWindowApp(t)
	shown := true
	a.SetWindow(func() {}, func() bool { return shown })
	appDo(t, a, "GET", "/pt4/status", "")
	appDo(t, a, "GET", "/pt4/limits", "")
	if a.quiet() {
		t.Fatal("a shown window in use should not be quiet")
	}
	shown = false
	if !a.quiet() {
		t.Fatal("a hidden window's polling should not count")
	}
	a.record(ReqLog{Time: time.Now(), Method: "GET", Path: "/pt4/limits"}) // the site
	if a.quiet() {
		t.Fatal("the site's requests still count")
	}
}

// Only a local program (no Origin) can ask the window to show.
func TestShowWindow(t *testing.T) {
	a := newWindowApp(t)
	shown := 0
	a.SetWindow(func() { shown++ }, func() bool { return true })
	post := func(origin string) int {
		req := httptest.NewRequest("POST", "/app/show", strings.NewReader("{}"))
		req.Host = "127.0.0.1:7878"
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		rec := httptest.NewRecorder()
		a.Handler().ServeHTTP(rec, req)
		return rec.Code
	}
	if code := post("https://aderugy.fr"); code != 403 || shown != 0 {
		t.Fatalf("a site could show the window: %d", code)
	}
	if code := post(""); code != 200 || shown != 1 {
		t.Fatalf("local show: %d, shown %d", code, shown)
	}
}
