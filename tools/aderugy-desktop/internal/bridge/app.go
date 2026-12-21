package bridge

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"path/filepath"
	"strconv"
	"sync"
	"time"

	"aderugy.fr/aderugy-desktop/internal/account"
	"aderugy.fr/aderugy-desktop/internal/pt4"
	"aderugy.fr/aderugy-desktop/internal/update"
)

// App is the whole bridge minus the tray: config, solver manager, HTTP server.
type App struct {
	Version string

	cfgPath string
	m       *Manager
	pt4     *pt4.Service
	acct    *account.Account
	upd     updater
	srv     *http.Server
	addr    string
	token   string // CSRF token for the status page forms (per run)

	// Desktop window hooks (nil when headless): bring the window to the front,
	// and whether it is shown (its requests don't hold back an update while
	// it sits hidden in the tray).
	show    func()
	visible func() bool
	open    func(url string) error // opens a URL in the default browser

	jobs jobStore // solve jobs (jobs.go)

	// Hands a link asked to replay, until the window's page takes them (replay.go).
	replayMu     sync.Mutex
	replayRefs   []string
	replayNotify func()

	logMu   sync.Mutex
	reqs    []ReqLog
	logTail []string
}

type ReqLog struct {
	Time   time.Time `json:"time"`
	Method string    `json:"method"`
	Path   string    `json:"path"`
	Origin string    `json:"origin,omitempty"`
	// App: made by the aderugy-desktop window rather than a browser tab.
	App      bool  `json:"app,omitempty"`
	Status   int   `json:"status"`
	Duration int64 `json:"ms"`
}

func NewApp(cfg Config, cfgPath, version string) *App {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	a := &App{Version: version, cfgPath: cfgPath, token: hex.EncodeToString(b)}
	a.m = NewManager(cfg)
	a.m.Logf = a.Logf
	a.pt4 = pt4.NewService(cfg.PT4)
	a.pt4.Logf = a.Logf
	a.acct = account.New(cfg.SupabaseURL, cfg.SupabaseKey, filepath.Join(DataDir(), "account.json"))
	a.upd.checker = update.NewChecker()
	a.upd.kick = make(chan struct{}, 1)
	return a
}

// SetWindow connects the desktop window (see internal/desktop).
func (a *App) SetWindow(show func(), visible func() bool) { a.show, a.visible = show, visible }

// SetOpener: how to open the browser (sign-in to aderugy.fr).
func (a *App) SetOpener(open func(url string) error) { a.open = open }

func (a *App) windowShown() bool { return a.visible != nil && a.visible() }

func (a *App) Manager() *Manager { return a.m }
func (a *App) Config() Config    { return a.m.Config() }

// URL of the status page.
func (a *App) URL() string { return fmt.Sprintf("http://127.0.0.1:%d/", a.Config().Port) }

// Logf writes to the log file (standard logger) and keeps a tail for the page.
func (a *App) Logf(format string, args ...any) {
	s := fmt.Sprintf(format, args...)
	log.Print(s)
	a.logMu.Lock()
	a.logTail = append(a.logTail, time.Now().Format("15:04:05 ")+s)
	if len(a.logTail) > 200 {
		a.logTail = a.logTail[len(a.logTail)-200:]
	}
	a.logMu.Unlock()
}

func (a *App) record(r ReqLog) {
	a.logMu.Lock()
	a.reqs = append(a.reqs, r)
	if len(a.reqs) > 100 {
		a.reqs = a.reqs[len(a.reqs)-100:]
	}
	a.logMu.Unlock()
}

// Listen binds 127.0.0.1 only (no firewall prompt, unreachable from the LAN)
// and serves in the background.
func (a *App) Listen() error {
	port := a.Config().Port
	a.addr = net.JoinHostPort("127.0.0.1", strconv.Itoa(port))
	ln, err := net.Listen("tcp", a.addr)
	if err != nil {
		return fmt.Errorf("cannot listen on %s (already used by another program?): %w", a.addr, err)
	}
	a.srv = &http.Server{
		Handler:           a.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	a.Logf("aderugy-desktop %s listening on http://%s", a.Version, a.addr)
	go func() {
		if err := a.srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			a.Logf("server stopped: %v", err)
		}
	}()
	return nil
}

func (a *App) Shutdown() {
	if a.srv != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = a.srv.Shutdown(ctx)
	}
	a.m.Close()
}

// SetGameMode switches game mode and saves it: on stops PioSOLVER and makes
// every solver request fail with ErrGameMode until it is switched off.
func (a *App) SetGameMode(on bool) error {
	c := a.Config()
	if c.GameMode == on {
		return nil
	}
	c.GameMode = on
	if err := c.Save(a.cfgPath); err != nil {
		return err
	}
	a.m.SetConfig(c)
	if on {
		a.Logf("game mode on: PioSOLVER off")
	} else {
		a.Logf("game mode off: PioSOLVER starts on demand again")
	}
	return nil
}

// SaveConfig validates, writes and applies a new config. A port change needs
// a restart of the bridge; the returned note says so.
func (a *App) SaveConfig(c Config) (note string, err error) {
	if err := c.Validate(); err != nil {
		return "", err
	}
	old := a.Config()
	c.GameMode = old.GameMode // only SetGameMode switches it
	if err := c.Save(a.cfgPath); err != nil {
		return "", err
	}
	a.m.SetConfig(c)
	if c.PT4 != old.PT4 {
		a.pt4.Configure(c.PT4)
	}
	a.Logf("settings saved")
	if c.Port != old.Port {
		return fmt.Sprintf("Saved. The new port %d applies after restarting aderugy-desktop.", c.Port), nil
	}
	return "Saved.", nil
}
