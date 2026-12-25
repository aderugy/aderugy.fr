package bridge

import (
	"encoding/json"
	"errors"
	"html/template"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"aderugy.fr/aderugy-desktop/internal/account"
)

// AppHandler serves the aderugy-desktop window (internal/desktop). It is never on
// the network: the webview reaches it in-process through Wails's asset
// server, so it needs none of the guards of Handler (Host, Origin, CORS,
// token). On top of the site's API it has the window's own endpoints:
//
//	GET  /api/status        state, recent requests, log, PT4, update
//	GET  /app/config        settings, version, data folder
//	POST /app/config        save settings (JSON Config)
//	POST /app/restart       stop the solver (it restarts on the next request)
//	POST /app/game-mode     {on}: game mode on (PioSOLVER off) or off
//	POST /app/update        check for an update now
//	GET  /app/account       signed in to aderugy.fr? {signedIn, email}
//	POST /app/login         start signing in: opens the browser (or returns {url})
//	POST /app/logout        sign out
//	GET  /app/ranges        the user's ranges (poker_ranges rows, from aderugy.fr)
//	GET  /app/prefs         the user's settings kept on the aderugy.fr account {palette, custom}
//	POST /app/prefs         {palette, custom?}: save them there
//	POST /app/equity        all-in equities of hands / ranges, 2–10 players (equity.go)
//	POST /app/replay/take   the hands a link asked to replay, once (replay.go)
//	     /app/spots…        spot studies saved on the account (spots.go)
//	PUT  /app/packs/{id}    trainer hands sent to the account, for the phone (packs.go)
func (a *App) AppHandler() http.Handler {
	mux := http.NewServeMux()
	a.apiRoutes(mux)
	mux.HandleFunc("GET /api/status", a.statusJSON)
	mux.HandleFunc("GET /app/config", a.appConfig)
	mux.HandleFunc("POST /app/config", a.appSaveConfig)
	mux.HandleFunc("POST /app/restart", a.appRestart)
	mux.HandleFunc("POST /app/game-mode", a.appGameMode)
	mux.HandleFunc("POST /app/update", a.appUpdate)
	mux.HandleFunc("GET /app/account", a.appAccount)
	mux.HandleFunc("POST /app/login", a.appLogin)
	mux.HandleFunc("POST /app/logout", a.appLogout)
	mux.HandleFunc("GET /app/ranges", a.appRanges)
	mux.HandleFunc("GET /app/prefs", a.appPrefs)
	mux.HandleFunc("POST /app/prefs", a.appSavePrefs)
	mux.HandleFunc("POST /app/equity", a.appEquity)
	mux.HandleFunc("POST /app/replay/take", a.takeReplay)
	a.spotRoutes(mux)
	mux.HandleFunc("PUT /app/packs/{id}", a.appSavePack)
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
			writeErr(w, http.StatusForbidden, "local_only", "Only aderugy-desktop itself can use this")
			return
		}
		next(w, r)
	}
}

func (a *App) showWindow(w http.ResponseWriter, r *http.Request) {
	if a.show == nil {
		writeErr(w, http.StatusNotFound, "no_window", "This aderugy-desktop has no window")
		return
	}
	a.show()
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// ShowRunning asks the aderugy-desktop already running on port to show its window.
func ShowRunning(port int) error {
	u := "http://127.0.0.1:" + strconv.Itoa(port) + "/app/show"
	c := &http.Client{Timeout: 3 * time.Second}
	res, err := c.Post(u, "application/json", strings.NewReader("{}"))
	if err != nil {
		return err
	}
	res.Body.Close()
	if res.StatusCode != 200 {
		return errors.New("aderugy-desktop answered " + res.Status)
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

func (a *App) appGameMode(w http.ResponseWriter, r *http.Request) {
	var body struct {
		On *bool `json:"on"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<10)).Decode(&body); err != nil || body.On == nil {
		writeErr(w, http.StatusBadRequest, "bad_json", `Expected {"on": true|false}`)
		return
	}
	if err := a.SetGameMode(*body.On); err != nil {
		writeErr(w, http.StatusInternalServerError, "save", "Game mode: "+err.Error())
		return
	}
	writeJSON(w, 200, map[string]bool{"on": a.Config().GameMode})
}

func (a *App) appUpdate(w http.ResponseWriter, r *http.Request) {
	msg := "Checking for updates… a newer version installs right away and aderugy-desktop restarts."
	if !a.CheckNow() {
		msg = "Can't check now (a local build, or a check is already running)."
	}
	writeJSON(w, 200, map[string]string{"message": msg})
}

/* --------------------------------------------------- aderugy.fr account */

func (a *App) callbackURL() string {
	port := portNum(a.addr)
	if port == 0 {
		port = a.Config().Port
	}
	return "http://127.0.0.1:" + strconv.Itoa(port) + "/auth/callback"
}

func (a *App) appAccount(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, a.acct.Status())
}

func (a *App) appLogin(w http.ResponseWriter, r *http.Request) {
	u, err := a.acct.LoginURL(a.callbackURL())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "login", err.Error())
		return
	}
	opened := false
	if a.open != nil {
		if err := a.open(u); err == nil {
			opened = true
		} else {
			a.Logf("account: cannot open the browser: %v", err)
		}
	}
	writeJSON(w, 200, map[string]any{"url": u, "opened": opened})
}

func (a *App) appLogout(w http.ResponseWriter, r *http.Request) {
	if err := a.acct.Logout(r.Context()); err != nil {
		writeErr(w, http.StatusInternalServerError, "logout", err.Error())
		return
	}
	a.Logf("account: signed out")
	writeJSON(w, 200, a.acct.Status())
}

// authCallback: the browser, back from Supabase with a code.
func (a *App) authCallback(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	page := func(status int, title, msg string) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
		w.WriteHeader(status)
		_ = callbackTmpl.Execute(w, map[string]string{"Title": title, "Message": msg})
	}
	if e := q.Get("error_description"); e != "" || q.Get("error") != "" {
		page(400, "Sign-in failed", firstNonEmpty(e, q.Get("error")))
		return
	}
	if err := a.acct.Callback(r.Context(), q.Get("code")); err != nil {
		a.Logf("account: sign-in failed: %v", err)
		page(400, "Sign-in failed", err.Error())
		return
	}
	st := a.acct.Status()
	a.Logf("account: signed in as %s", st.Email)
	if a.show != nil {
		a.show()
	}
	page(200, "Signed in to aderugy-desktop", "Signed in as "+st.Email+". You can close this tab and go back to aderugy-desktop.")
}

var callbackTmpl = template.Must(template.New("cb").Parse(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>{{.Title}}</title>
<style>body{font:15px system-ui,sans-serif;margin:0;display:grid;place-items:center;height:100vh;background:#111110;color:#eceae4}
main{max-width:28rem;padding:1.5rem;border:1px solid #2c2c2a;border-radius:12px;background:#1a1a19}h1{font-size:17px;margin:0 0 .5rem}p{margin:0;color:#9a9a92}</style>
</head><body><main><h1>{{.Title}}</h1><p>{{.Message}}</p></main></body></html>`))

// appRanges: the signed-in user's poker_ranges rows, as PostgREST gives them.
func (a *App) appRanges(w http.ResponseWriter, r *http.Request) {
	raw, err := a.acct.Rest(r.Context(),
		"poker_ranges?select=collection,grp,name,hero,villain,variant,range,sort&order=collection,grp,sort,name")
	if errors.Is(err, account.ErrSignedOut) {
		writeErr(w, http.StatusUnauthorized, "signed_out", "Sign in to aderugy.fr (Settings) to see your ranges")
		return
	}
	if err != nil {
		writeErr(w, http.StatusBadGateway, "ranges", err.Error())
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(raw)
}

// Built-in palettes (src/lib/solver/colors.ts ACTION_PALETTES).
var actionPalettes = map[string]bool{"pio": true, "pastel": true, "vivid": true}

// The user's own palettes (colors.ts CustomPalette), with the same limits.
const (
	maxCustomPalettes = 12
	maxPaletteLabel   = 24
)

var (
	hexColor        = regexp.MustCompile(`^#[0-9a-f]{6}$`)
	customPaletteID = regexp.MustCompile(`^c[a-z0-9]{1,16}$`)
)

type customPalette struct {
	ID      string   `json:"id"`
	Label   string   `json:"label"`
	Ramp    []string `json:"ramp"`
	Passive string   `json:"passive"`
	Fold    string   `json:"fold"`
}

func (p customPalette) valid() bool {
	label := strings.TrimSpace(p.Label)
	if !customPaletteID.MatchString(p.ID) || label == "" || utf8.RuneCountInString(p.Label) > maxPaletteLabel || len(p.Ramp) != 4 {
		return false
	}
	for _, c := range append([]string{p.Passive, p.Fold}, p.Ramp...) {
		if !hexColor.MatchString(c) {
			return false
		}
	}
	return true
}

// cleanPalettes keeps the valid palettes of a stored list (any JSON shape),
// without duplicate ids, at most maxCustomPalettes.
func cleanPalettes(v any) []customPalette {
	raw, err := json.Marshal(v)
	if err != nil {
		return []customPalette{}
	}
	var items []json.RawMessage
	if json.Unmarshal(raw, &items) != nil {
		return []customPalette{}
	}
	out := []customPalette{}
	seen := map[string]bool{}
	for _, it := range items {
		var p customPalette
		if json.Unmarshal(it, &p) != nil || !p.valid() || seen[p.ID] {
			continue
		}
		seen[p.ID] = true
		p.Label = strings.TrimSpace(p.Label)
		out = append(out, p)
		if len(out) == maxCustomPalettes {
			break
		}
	}
	return out
}

func paletteKnown(id string, custom []customPalette) bool {
	if actionPalettes[id] {
		return true
	}
	for _, p := range custom {
		if p.ID == id {
			return true
		}
	}
	return false
}

// prefsBody: the account's settings the window uses, from user_metadata.
type prefsBody struct {
	Palette string          `json:"palette,omitempty"`
	Custom  []customPalette `json:"custom"`
}

func prefsOf(meta map[string]any) prefsBody {
	custom := cleanPalettes(meta["poker_custom_palettes"])
	p, _ := meta["poker_palette"].(string)
	if !paletteKnown(p, custom) {
		p = ""
	}
	return prefsBody{Palette: p, Custom: custom}
}

func (a *App) prefsErr(w http.ResponseWriter, err error) {
	if errors.Is(err, account.ErrSignedOut) {
		writeErr(w, http.StatusUnauthorized, "signed_out", "Not signed in to aderugy.fr")
		return
	}
	writeErr(w, http.StatusBadGateway, "prefs", err.Error())
}

func (a *App) appPrefs(w http.ResponseWriter, r *http.Request) {
	meta, err := a.acct.Prefs(r.Context())
	if err != nil {
		a.prefsErr(w, err)
		return
	}
	writeJSON(w, 200, prefsOf(meta))
}

// appSavePrefs saves {palette, custom}: custom is the whole list of the
// user's palettes (left as it is when absent), palette the one in use.
func (a *App) appSavePrefs(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Palette string             `json:"palette"`
		Custom  *[]json.RawMessage `json:"custom"`
	}
	bad := func() {
		writeErr(w, http.StatusBadRequest, "bad_json",
			`Expected {"palette": "pio"|"pastel"|"vivid"|custom id, "custom": [{"id","label","ramp":[4 × "#rrggbb"],"passive","fold"}]}`)
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 32<<10)).Decode(&body); err != nil {
		bad()
		return
	}
	set := map[string]any{"poker_palette": body.Palette}
	if body.Custom != nil {
		custom := cleanPalettes(*body.Custom)
		if len(custom) != len(*body.Custom) {
			bad()
			return
		}
		if !paletteKnown(body.Palette, custom) {
			bad()
			return
		}
		set["poker_custom_palettes"] = custom
	} else if !actionPalettes[body.Palette] && !customPaletteID.MatchString(body.Palette) {
		bad()
		return
	}
	meta, err := a.acct.SetPrefs(r.Context(), set)
	if err != nil {
		a.prefsErr(w, err)
		return
	}
	writeJSON(w, 200, prefsOf(meta))
}

func firstNonEmpty(s ...string) string {
	for _, x := range s {
		if strings.TrimSpace(x) != "" {
			return x
		}
	}
	return ""
}

func portNum(addr string) int {
	n, _ := strconv.Atoi(portOf(addr))
	return n
}
