package bridge

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestUpdaterInstallsNewerRelease(t *testing.T) {
	body := []byte("MZ new installer")
	sum := sha256.Sum256(body)
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/releases":
			fmt.Fprintf(w, `[{"tag_name":"aderugy-desktop-v0.2.0","assets":[
			  {"name":"aderugy-desktop-Setup-0.2.0.exe","browser_download_url":"%[1]s/a.exe"},
			  {"name":"aderugy-desktop-Setup-0.2.0.exe.sha256","browser_download_url":"%[1]s/a.sha256"}]}]`, srv.URL)
		case "/a.exe":
			w.Write(body)
		case "/a.sha256":
			fmt.Fprint(w, hex.EncodeToString(sum[:]))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	cfg := DefaultConfig()
	cfg.PioPath = filepath.Join(t.TempDir(), "missing.exe")
	a := NewApp(cfg, filepath.Join(t.TempDir(), "config.json"), "0.1.0")
	defer a.Shutdown()
	a.upd.checker.API = srv.URL + "/releases"
	a.upd.checker.LatestAPI = "" // the fake list only, never the real GitHub
	installed := make(chan string, 1)
	a.SetInstaller(func(p string) error { installed <- p; return nil })
	a.StartUpdater()
	if !a.CheckNow() {
		t.Fatal("CheckNow refused")
	}
	select {
	case p := <-installed:
		got, _ := os.ReadFile(p)
		if string(got) != string(body) {
			t.Fatalf("installer content %q", got)
		}
	case <-time.After(10 * time.Second):
		t.Fatalf("no install; status %+v", a.UpdateStatus())
	}
	if st := a.UpdateStatus(); st.State != "installing" || st.Latest != "0.2.0" {
		t.Fatalf("status %+v", st)
	}
}

func TestUpdaterOffForDevBuilds(t *testing.T) {
	cfg := DefaultConfig()
	cfg.PioPath = filepath.Join(t.TempDir(), "missing.exe")
	a := NewApp(cfg, filepath.Join(t.TempDir(), "config.json"), "dev")
	defer a.Shutdown()
	a.StartUpdater()
	if a.CheckNow() || a.UpdateStatus().State != "dev" {
		t.Fatalf("dev build: %+v", a.UpdateStatus())
	}
}

func TestQuietIgnoresPings(t *testing.T) {
	cfg := DefaultConfig()
	cfg.PioPath = filepath.Join(t.TempDir(), "missing.exe")
	a := NewApp(cfg, filepath.Join(t.TempDir(), "config.json"), "0.1.0")
	defer a.Shutdown()
	a.record(ReqLog{Time: time.Now(), Path: "/pt4/status"})
	a.record(ReqLog{Time: time.Now(), Path: "/api/health"})
	if !a.quiet() {
		t.Fatal("pings should not count as use")
	}
	a.record(ReqLog{Time: time.Now(), Path: "/pt4/hud?ids=1"})
	if a.quiet() {
		t.Fatal("a HUD request is use")
	}
}
