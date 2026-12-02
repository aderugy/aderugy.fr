// Package update finds a newer aderugy-desktop release on GitHub and downloads its
// installer.
//
// Releases are tagged aderugy-desktop-vX.Y.Z and carry two assets:
// aderugy-desktop-Setup-X.Y.Z.exe and aderugy-desktop-Setup-X.Y.Z.exe.sha256 (built by
// .github/workflows/aderugy-desktop-release.yml). The installer is fetched over
// HTTPS and checked against the checksum before it is handed back; running it
// is the caller's job (Windows only).
package update

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const (
	DefaultAPI = "https://api.github.com/repos/aderugy/aderugy.fr/releases?per_page=50"
	TagPrefix  = "aderugy-desktop-v"
	// MaxInstaller caps a download; the installer is about 3 MB.
	MaxInstaller = 100 << 20
)

// Release is the newest aderugy-desktop release found.
type Release struct {
	Version       string `json:"version"`
	Tag           string `json:"tag"`
	Page          string `json:"page"`
	InstallerURL  string `json:"-"`
	ChecksumURL   string `json:"-"`
	InstallerName string `json:"-"`
}

type Checker struct {
	API    string
	Client *http.Client
}

func NewChecker() *Checker {
	return &Checker{API: DefaultAPI, Client: &http.Client{Timeout: 5 * time.Minute}}
}

type ghRelease struct {
	TagName    string `json:"tag_name"`
	Draft      bool   `json:"draft"`
	Prerelease bool   `json:"prerelease"`
	HTMLURL    string `json:"html_url"`
	Assets     []struct {
		Name string `json:"name"`
		URL  string `json:"browser_download_url"`
	} `json:"assets"`
}

// Latest returns the highest published release that has both assets, or nil
// when there is none.
func (c *Checker) Latest(ctx context.Context) (*Release, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.API, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "aderugy-desktop-updater")
	resp, err := c.Client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("release list: HTTP %d", resp.StatusCode)
	}
	var list []ghRelease
	if err := json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(&list); err != nil {
		return nil, fmt.Errorf("release list: %w", err)
	}
	var best *Release
	for _, r := range list {
		if r.Draft || r.Prerelease || !strings.HasPrefix(r.TagName, TagPrefix) {
			continue
		}
		v := strings.TrimPrefix(r.TagName, TagPrefix)
		if _, ok := parse(v); !ok {
			continue
		}
		name := "aderugy-desktop-Setup-" + v + ".exe"
		rel := &Release{Version: v, Tag: r.TagName, Page: r.HTMLURL, InstallerName: name}
		for _, a := range r.Assets {
			switch a.Name {
			case name:
				rel.InstallerURL = a.URL
			case name + ".sha256":
				rel.ChecksumURL = a.URL
			}
		}
		if rel.InstallerURL == "" || rel.ChecksumURL == "" {
			continue
		}
		if best == nil || Newer(rel.Version, best.Version) {
			best = rel
		}
	}
	return best, nil
}

// Download fetches the installer into dir and checks its SHA-256. It returns
// the path of the verified file.
func (c *Checker) Download(ctx context.Context, rel *Release, dir string) (string, error) {
	sumBody, err := c.get(ctx, rel.ChecksumURL, 4096)
	if err != nil {
		return "", fmt.Errorf("checksum: %w", err)
	}
	want, err := parseChecksum(string(sumBody))
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	dst := filepath.Join(dir, rel.InstallerName)
	tmp := dst + ".part"
	if err := c.fetchTo(ctx, rel.InstallerURL, tmp, want); err != nil {
		_ = os.Remove(tmp)
		return "", err
	}
	_ = os.Remove(dst)
	if err := os.Rename(tmp, dst); err != nil {
		return "", err
	}
	return dst, nil
}

func (c *Checker) fetchTo(ctx context.Context, url, path, wantHex string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "aderugy-desktop-updater")
	resp, err := c.Client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("installer: HTTP %d", resp.StatusCode)
	}
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, h), io.LimitReader(resp.Body, MaxInstaller+1))
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return fmt.Errorf("installer: %w", err)
	}
	if n > MaxInstaller {
		return errors.New("installer: larger than 100 MB, refused")
	}
	if got := hex.EncodeToString(h.Sum(nil)); got != wantHex {
		return fmt.Errorf("installer: checksum mismatch (got %s, want %s)", got, wantHex)
	}
	return nil
}

func (c *Checker) get(ctx context.Context, url string, max int64) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "aderugy-desktop-updater")
	resp, err := c.Client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, max))
}

// parseChecksum reads "hex" or "hex  filename" (sha256sum format).
func parseChecksum(s string) (string, error) {
	f := strings.Fields(s)
	if len(f) == 0 {
		return "", errors.New("checksum file is empty")
	}
	h := strings.ToLower(f[0])
	if len(h) != 64 {
		return "", fmt.Errorf("checksum %q is not a SHA-256", f[0])
	}
	if _, err := hex.DecodeString(h); err != nil {
		return "", fmt.Errorf("checksum %q is not hex", f[0])
	}
	return h, nil
}

// Newer reports whether version a is strictly above b. Both are X.Y.Z;
// anything else (e.g. "dev") is never newer and never older.
func Newer(a, b string) bool {
	pa, ok1 := parse(a)
	pb, ok2 := parse(b)
	if !ok1 || !ok2 {
		return false
	}
	for i := range pa {
		if pa[i] != pb[i] {
			return pa[i] > pb[i]
		}
	}
	return false
}

// Valid reports whether v is a release version (X.Y.Z), i.e. not a dev build.
func Valid(v string) bool { _, ok := parse(v); return ok }

func parse(v string) ([3]int, bool) {
	var out [3]int
	parts := strings.Split(strings.TrimPrefix(v, "v"), ".")
	if len(parts) != 3 {
		return out, false
	}
	for i, p := range parts {
		n, err := strconv.Atoi(p)
		if err != nil || n < 0 {
			return out, false
		}
		out[i] = n
	}
	return out, true
}
