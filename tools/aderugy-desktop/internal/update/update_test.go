package update

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestNewer(t *testing.T) {
	cases := []struct {
		a, b string
		want bool
	}{
		{"0.2.0", "0.1.0", true},
		{"0.10.0", "0.9.9", true},
		{"1.0.0", "0.99.99", true},
		{"0.1.0", "0.1.0", false},
		{"0.1.0", "0.2.0", false},
		{"0.2.0", "dev", false},
		{"dev", "0.1.0", false},
		{"0.2", "0.1.0", false},
	}
	for _, c := range cases {
		if got := Newer(c.a, c.b); got != c.want {
			t.Errorf("Newer(%q, %q) = %v, want %v", c.a, c.b, got, c.want)
		}
	}
	if Valid("dev") || !Valid("0.2.0") {
		t.Error("Valid")
	}
}

// fakeGitHub serves a release list and the assets it points to.
func fakeGitHub(t *testing.T, installer []byte, sum string) *httptest.Server {
	t.Helper()
	var srv *httptest.Server
	mux := http.NewServeMux()
	mux.HandleFunc("/releases", func(w http.ResponseWriter, r *http.Request) {
		asset := func(name string) string {
			return fmt.Sprintf(`{"name":%q,"browser_download_url":%q}`, name, srv.URL+"/dl/"+name)
		}
		fmt.Fprintf(w, `[
		  {"tag_name":"aderugy-desktop-v0.3.0","draft":true,"assets":[%s,%s]},
		  {"tag_name":"aderugy-desktop-v0.2.5","prerelease":true,"assets":[%s,%s]},
		  {"tag_name":"site-v9.0.0","assets":[]},
		  {"tag_name":"aderugy-desktop-v0.2.1","html_url":"https://example/r","assets":[%s,%s]},
		  {"tag_name":"aderugy-desktop-v0.2.4","assets":[%s]},
		  {"tag_name":"aderugy-desktop-v0.1.0","assets":[%s,%s]}
		]`,
			asset("aderugy-desktop-Setup-0.3.0.exe"), asset("aderugy-desktop-Setup-0.3.0.exe.sha256"),
			asset("aderugy-desktop-Setup-0.2.5.exe"), asset("aderugy-desktop-Setup-0.2.5.exe.sha256"),
			asset("aderugy-desktop-Setup-0.2.1.exe"), asset("aderugy-desktop-Setup-0.2.1.exe.sha256"),
			asset("aderugy-desktop-Setup-0.2.4.exe"),
			asset("aderugy-desktop-Setup-0.1.0.exe"), asset("aderugy-desktop-Setup-0.1.0.exe.sha256"))
	})
	// The list lags: 0.2.2 is only in /releases/latest.
	mux.HandleFunc("/releases/latest", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, `{"tag_name":"aderugy-desktop-v0.2.2","html_url":"https://example/r2","assets":[{"name":"aderugy-desktop-Setup-0.2.2.exe","browser_download_url":%q},{"name":"aderugy-desktop-Setup-0.2.2.exe.sha256","browser_download_url":%q}]}`,
			srv.URL+"/dl/aderugy-desktop-Setup-0.2.2.exe", srv.URL+"/dl/aderugy-desktop-Setup-0.2.2.exe.sha256")
	})
	mux.HandleFunc("/dl/aderugy-desktop-Setup-0.2.1.exe", func(w http.ResponseWriter, r *http.Request) { w.Write(installer) })
	mux.HandleFunc("/dl/aderugy-desktop-Setup-0.2.1.exe.sha256", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, sum)
	})
	srv = httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv
}

func TestLatestAndDownload(t *testing.T) {
	body := []byte("MZ fake installer")
	h := sha256.Sum256(body)
	srv := fakeGitHub(t, body, strings.ToUpper(hex.EncodeToString(h[:]))+"  aderugy-desktop-Setup-0.2.1.exe\n")
	c := &Checker{API: srv.URL + "/releases", Client: srv.Client()}

	rel, err := c.Latest(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	// 0.3.0 is a draft, 0.2.5 a prerelease, 0.2.4 lacks its checksum.
	if rel == nil || rel.Version != "0.2.1" || rel.Page != "https://example/r" {
		t.Fatalf("latest = %+v", rel)
	}
	dir := t.TempDir()
	path, err := c.Download(context.Background(), rel, dir)
	if err != nil {
		t.Fatal(err)
	}
	got, _ := os.ReadFile(path)
	if string(got) != string(body) || !strings.HasSuffix(path, "aderugy-desktop-Setup-0.2.1.exe") {
		t.Fatalf("downloaded %q to %s", got, path)
	}
}

func TestDownloadRejectsBadChecksum(t *testing.T) {
	srv := fakeGitHub(t, []byte("tampered"), strings.Repeat("ab", 32))
	c := &Checker{API: srv.URL + "/releases", Client: srv.Client()}
	rel, err := c.Latest(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	if _, err := c.Download(context.Background(), rel, dir); err == nil || !strings.Contains(err.Error(), "mismatch") {
		t.Fatalf("err = %v", err)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("left files behind: %v", entries)
	}
}

func TestParseChecksum(t *testing.T) {
	for _, bad := range []string{"", "abc", strings.Repeat("zz", 32)} {
		if _, err := parseChecksum(bad); err == nil {
			t.Errorf("parseChecksum(%q) accepted", bad)
		}
	}
}

func TestLatestSeesWhatTheListMisses(t *testing.T) {
	srv := fakeGitHub(t, nil, "")
	c := &Checker{API: srv.URL + "/releases", LatestAPI: srv.URL + "/releases/latest", Client: srv.Client()}
	rel, err := c.Latest(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if rel == nil || rel.Version != "0.2.2" || rel.Page != "https://example/r2" {
		t.Fatalf("latest = %+v", rel)
	}
	// The list down, /releases/latest still answers.
	c.API = srv.URL + "/nope"
	if rel, err := c.Latest(context.Background()); err != nil || rel == nil || rel.Version != "0.2.2" {
		t.Fatalf("list down: %+v, %v", rel, err)
	}
	// Both down: an error.
	c.LatestAPI = srv.URL + "/nope"
	if _, err := c.Latest(context.Background()); err == nil {
		t.Fatal("both down: no error")
	}
}
