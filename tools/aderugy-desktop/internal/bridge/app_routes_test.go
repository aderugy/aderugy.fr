package bridge

import (
	"encoding/json"
	"net/http"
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

func TestAppHandlerSignedOut(t *testing.T) {
	a := newWindowApp(t)
	code, body := appDo(t, a, "GET", "/app/account", "")
	if code != 200 || body["signedIn"] != false {
		t.Fatalf("account: %d %v", code, body)
	}
	if code, body = appDo(t, a, "GET", "/app/ranges", ""); code != 401 || body["error"] != "signed_out" {
		t.Fatalf("ranges signed out: %d %v", code, body)
	}
	if code, body = appDo(t, a, "GET", "/app/prefs", ""); code != 401 || body["error"] != "signed_out" {
		t.Fatalf("prefs signed out: %d %v", code, body)
	}
	if code, _ = appDo(t, a, "POST", "/app/prefs", `{"palette":"neon"}`); code != 400 {
		t.Fatalf("unknown palette accepted: %d", code)
	}
	opened := ""
	a.SetOpener(func(u string) error { opened = u; return nil })
	code, body = appDo(t, a, "POST", "/app/login", "")
	if code != 200 || body["opened"] != true || !strings.Contains(opened, "/auth/v1/authorize?") ||
		!strings.Contains(opened, "code_challenge_method=s256") ||
		!strings.Contains(opened, "redirect_to=http%3A%2F%2F127.0.0.1%3A7878%2Fauth%2Fcallback") {
		t.Fatalf("login: %d %v %s", code, body, opened)
	}
}

// A callback nobody started is refused, and doesn't sign in.
func TestAuthCallbackUnexpected(t *testing.T) {
	a := newWindowApp(t)
	req := httptest.NewRequest("GET", "/auth/callback?code=abc", nil)
	req.Host = "127.0.0.1:7878"
	rec := httptest.NewRecorder()
	a.Handler().ServeHTTP(rec, req)
	if rec.Code != 400 || a.acct.Status().SignedIn {
		t.Fatalf("unexpected callback: %d", rec.Code)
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

func TestAppGameMode(t *testing.T) {
	a := newWindowApp(t)
	if code, body := appDo(t, a, "POST", "/app/game-mode", `{"on":true}`); code != 200 || body["on"] != true {
		t.Fatalf("on: %d %v", code, body)
	}
	if code, body := appDo(t, a, "GET", "/api/status", ""); code != 200 || body["gameMode"] != true {
		t.Fatalf("status: %d %v", code, body)
	}
	if code, body := appDo(t, a, "GET", "/api/hand-order", ""); code != http.StatusLocked || body["error"] != "game_mode" {
		t.Fatalf("solver request in game mode: %d %v", code, body)
	}
	// The settings page posts the whole config, game mode included: ignored.
	c := a.Config()
	c.GameMode = false
	b, _ := json.Marshal(c)
	if code, _ := appDo(t, a, "POST", "/app/config", string(b)); code != 200 || !a.Config().GameMode {
		t.Fatalf("settings save switched game mode off: %d", code)
	}
	if code, body := appDo(t, a, "POST", "/app/game-mode", `{"on":false}`); code != 200 || body["on"] != false {
		t.Fatalf("off: %d %v", code, body)
	}
	if code, _ := appDo(t, a, "POST", "/app/game-mode", `{}`); code != 400 {
		t.Fatalf("missing on: %d", code)
	}
}

// Spot studies: ids and bodies are checked before anything goes out; signed
// out, every route says so.
func TestAppSpotsChecks(t *testing.T) {
	a := newWindowApp(t)
	const id = "5a000000-0000-4000-8000-000000000001"
	for _, c := range []struct {
		method, path, body string
		code               int
		err                string
	}{
		{"GET", "/app/spots", "", 401, "signed_out"},
		{"GET", "/app/spots/" + id, "", 401, "signed_out"},
		{"PUT", "/app/spots/" + id, `{"name":"a","data":{"board":[]}}`, 401, "signed_out"},
		{"DELETE", "/app/spots/" + id, "", 401, "signed_out"},
		{"GET", "/app/spots/nope", "", 400, "bad_id"},
		{"DELETE", "/app/spots/1;drop", "", 400, "bad_id"},
		{"PUT", "/app/spots/" + id, `{"name":"a"}`, 400, "bad_data"},
		{"PUT", "/app/spots/" + id, `{"name":"a","data":[1]}`, 400, "bad_data"},
		{"PUT", "/app/spots/" + id, `not json`, 400, "bad_json"},
		{"PUT", "/app/spots/" + id, `{"name":"a","data":{"x":"` + strings.Repeat("x", maxSpotBytes) + `"}}`, 413, "too_large"},
	} {
		code, body := appDo(t, a, c.method, c.path, c.body)
		if code != c.code || body["error"] != c.err {
			t.Errorf("%s %s: %d %v, want %d %s", c.method, c.path, code, body, c.code, c.err)
		}
	}
}

// Trainer trees: checked before anything goes out, like the spots.
func TestAppTreesChecks(t *testing.T) {
	a := newWindowApp(t)
	const group = "/app/trees/9a000000-0000-4000-8000-000000000001"
	const id = "/9a000000-0000-4000-8000-000000000002"
	good := `{"name":"a","file":"SRP/x.cfr","board":"Kh 7d 2c","turns":"As","stamp":"1","data":"H4sIAAAA"}`
	for _, c := range []struct {
		method, path, body string
		code               int
		err                string
	}{
		{"GET", group, "", 401, "signed_out"},
		{"PUT", group, good, 401, "signed_out"},
		{"PATCH", group, `{"name":"b"}`, 401, "signed_out"},
		{"DELETE", group + id, "", 401, "signed_out"},
		{"GET", "/app/trees/nope", "", 400, "bad_id"},
		{"PUT", "/app/trees/nope", good, 400, "bad_id"},
		{"DELETE", group + "/nope", "", 400, "bad_id"},
		{"PUT", group, `{"name":"a","data":"H4sIAAAA"}`, 400, "bad_data"},
		{"PUT", group, `{"file":"x.cfr","data":"{}"}`, 400, "bad_data"},
		{"PUT", group, `not json`, 400, "bad_data"},
		{"PATCH", group, `not json`, 400, "bad_data"},
		{"PUT", group, `{"file":"x.cfr","data":"` + strings.Repeat("x", maxTreeBytes+9000) + `"}`, 413, "too_large"},
	} {
		code, body := appDo(t, a, c.method, c.path, c.body)
		if code != c.code || body["error"] != c.err {
			t.Errorf("%s %s: %d %v, want %d %s", c.method, c.path, code, body, c.code, c.err)
		}
	}
}

func TestCustomPalettes(t *testing.T) {
	good := map[string]any{"id": "cabc1", "label": " Mine ", "ramp": []any{"#111111", "#222222", "#333333", "#444444"}, "passive": "#00ff00", "fold": "#0000ff"}
	bad := map[string]any{"id": "cabc2", "label": "Bad", "ramp": []any{"#111111", "#222222", "#333333"}, "passive": "#00ff00", "fold": "#0000ff"}
	got := cleanPalettes([]any{good, bad, good, "junk"})
	if len(got) != 1 || got[0].Label != "Mine" {
		t.Fatalf("cleanPalettes: %+v", got)
	}
	p := prefsOf(map[string]any{"poker_palette": "cabc1", "poker_custom_palettes": []any{good}})
	if p.Palette != "cabc1" || len(p.Custom) != 1 {
		t.Fatalf("prefsOf: %+v", p)
	}
	if p = prefsOf(map[string]any{"poker_palette": "cgone"}); p.Palette != "" || p.Custom == nil {
		t.Fatalf("a deleted palette should not be in use: %+v", p)
	}

	a := newWindowApp(t)
	for _, body := range []string{
		`{"palette":"cnope","custom":[]}`, // not in the list
		`{"palette":"pio","custom":[{"id":"x","label":"a","ramp":[],"passive":"#000000","fold":"#000000"}]}`,
		`{"palette":"pio","custom":[` + strings.Repeat(`{},`, 3) + `{}]}`,
	} {
		if code, _ := appDo(t, a, "POST", "/app/prefs", body); code != 400 {
			t.Fatalf("%s accepted: %d", body, code)
		}
	}
	// Valid: reaches the account, which is signed out here.
	b, _ := json.Marshal(map[string]any{"palette": "cabc1", "custom": []any{good}})
	if code, body := appDo(t, a, "POST", "/app/prefs", string(b)); code != 401 {
		t.Fatalf("valid prefs: %d %v", code, body)
	}
}
