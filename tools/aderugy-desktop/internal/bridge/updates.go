package bridge

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"aderugy.fr/aderugy-desktop/internal/update"
)

// UpdateStatus is shown on the status page and in the tray.
type UpdateStatus struct {
	// State: dev (a local build, never updates) · off · idle · checking ·
	// up_to_date · downloading · waiting (downloaded, installs once the bridge
	// is unused) · installing · error
	State   string    `json:"state"`
	Latest  string    `json:"latest,omitempty"`
	Page    string    `json:"page,omitempty"`
	Message string    `json:"message,omitempty"`
	Checked time.Time `json:"checked,omitempty"`
}

const (
	updateEvery     = 6 * time.Hour
	updateFirstWait = 2 * time.Minute
	// quietFor: no request for this long before an automatic install, so an
	// update never lands in the middle of a session at the table.
	quietFor = 5 * time.Minute
)

type updater struct {
	mu      sync.Mutex
	st      UpdateStatus
	running bool // a check/install is in progress
	checker *update.Checker
	kick    chan struct{}
	// Install runs a downloaded installer and makes the bridge quit. Set by
	// the Windows tray; nil elsewhere (the installer is only downloaded).
	Install func(path string) error
}

// SetInstaller is called by the Windows front end before StartUpdater.
func (a *App) SetInstaller(f func(path string) error) { a.upd.Install = f }

func (a *App) UpdateStatus() UpdateStatus {
	a.upd.mu.Lock()
	defer a.upd.mu.Unlock()
	return a.upd.st
}

func (a *App) setUpdate(f func(*UpdateStatus)) {
	a.upd.mu.Lock()
	f(&a.upd.st)
	a.upd.mu.Unlock()
}

// StartUpdater checks shortly after start, then every 6 h, and on CheckNow.
func (a *App) StartUpdater() {
	if !update.Valid(a.Version) {
		a.setUpdate(func(s *UpdateStatus) { *s = UpdateStatus{State: "dev", Message: "Local build: updates are off."} })
		return
	}
	a.setUpdate(func(s *UpdateStatus) { s.State = "idle" })
	go func() {
		t := time.NewTimer(updateFirstWait)
		defer t.Stop()
		for {
			manual := false
			select {
			case <-t.C:
			case <-a.upd.kick:
				manual = true
				if !t.Stop() {
					select {
					case <-t.C:
					default:
					}
				}
			}
			if manual || a.Config().AutoUpdate {
				a.runUpdate(manual)
			} else {
				a.setUpdate(func(s *UpdateStatus) { s.State = "off"; s.Message = "Automatic updates are off." })
			}
			t.Reset(updateEvery)
		}
	}()
}

// CheckNow asks for an immediate check; a newer release is installed right
// away, without waiting for the bridge to be unused. False if updates are
// unavailable (dev build) or a check is already running.
func (a *App) CheckNow() bool {
	if !update.Valid(a.Version) {
		return false
	}
	select {
	case a.upd.kick <- struct{}{}:
		return true
	default:
		return false
	}
}

func (a *App) runUpdate(manual bool) {
	a.upd.mu.Lock()
	if a.upd.running {
		a.upd.mu.Unlock()
		return
	}
	a.upd.running = true
	a.upd.mu.Unlock()
	defer func() {
		a.upd.mu.Lock()
		a.upd.running = false
		a.upd.mu.Unlock()
	}()

	fail := func(msg string, err error) {
		a.Logf("update: %s: %v", msg, err)
		a.setUpdate(func(s *UpdateStatus) { s.State = "error"; s.Message = msg + ": " + err.Error() })
	}

	a.setUpdate(func(s *UpdateStatus) { s.State = "checking"; s.Message = "" })
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	rel, err := a.upd.checker.Latest(ctx)
	now := time.Now()
	if err != nil {
		a.setUpdate(func(s *UpdateStatus) { s.Checked = now })
		fail("check failed", err)
		return
	}
	if rel == nil || !update.Newer(rel.Version, a.Version) {
		a.setUpdate(func(s *UpdateStatus) {
			*s = UpdateStatus{State: "up_to_date", Checked: now, Latest: a.Version}
		})
		if manual {
			a.Logf("update: v%s is the latest", a.Version)
		}
		return
	}

	a.Logf("update: v%s available (running v%s), downloading", rel.Version, a.Version)
	a.setUpdate(func(s *UpdateStatus) {
		*s = UpdateStatus{State: "downloading", Checked: now, Latest: rel.Version, Page: rel.Page}
	})
	dir := filepath.Join(os.TempDir(), "aderugy-desktop-update")
	_ = os.RemoveAll(dir)
	path, err := a.upd.checker.Download(ctx, rel, dir)
	if err != nil {
		fail("download failed", err)
		return
	}
	if a.upd.Install == nil {
		a.setUpdate(func(s *UpdateStatus) {
			s.State = "waiting"
			s.Message = "Downloaded to " + path + " (install it by hand)."
		})
		return
	}

	if !manual {
		a.setUpdate(func(s *UpdateStatus) {
			s.State = "waiting"
			s.Message = "Installs once the bridge has been unused for 5 minutes."
		})
		for !a.quiet() {
			select {
			case <-time.After(time.Minute):
			case <-a.upd.kick: // "Check for updates" while waiting = install now
				goto install
			}
		}
	}
install:
	a.Logf("update: installing v%s; aderugy-desktop restarts by itself", rel.Version)
	a.setUpdate(func(s *UpdateStatus) { s.State = "installing"; s.Message = "" })
	if err := a.upd.Install(path); err != nil {
		fail("install failed", err)
	}
}

// quiet: no request for quietFor and the solver is not working.
func (a *App) quiet() bool {
	switch a.m.Status().State {
	case StateBusy, StateStarting:
		return false
	}
	a.logMu.Lock()
	defer a.logMu.Unlock()
	for i := len(a.reqs) - 1; i >= 0; i-- {
		q := a.reqs[i]
		if time.Since(q.Time) >= quietFor {
			break
		}
		if q.App && !a.windowShown() {
			continue // the window polls while hidden in the tray
		}
		if !isPing(q.Path) {
			return false
		}
	}
	return true
}

// isPing: requests a page open in the background repeats on its own; they do
// not mean someone is using the bridge.
func isPing(path string) bool {
	return strings.HasPrefix(path, "/api/health") || strings.HasPrefix(path, "/pt4/status") || path == "/"
}
