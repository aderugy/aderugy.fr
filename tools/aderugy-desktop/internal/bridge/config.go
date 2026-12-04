package bridge

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"aderugy.fr/aderugy-desktop/internal/pt4"
)

// Config is stored as JSON in %APPDATA%\aderugy-desktop\config.json.
type Config struct {
	PioPath        string   `json:"pioPath"`
	SolvesDir      string   `json:"solvesDir"`
	Port           int      `json:"port"`
	AllowedOrigins []string `json:"allowedOrigins"`
	// IdleMinutes: the solver is stopped after this long without a request
	// (it restarts in ~0.3 s on the next one). 0 = never.
	IdleMinutes int `json:"idleMinutes"`
	// PT4: PokerTracker 4 database, postgres://user:password@host:port/db
	// (a read-only role). Empty = the /pt4 endpoints are off.
	PT4 string `json:"pt4"`
	// AutoUpdate: install new releases from GitHub by itself (checked every
	// 6 h, installed when the bridge has been unused for a few minutes).
	AutoUpdate bool `json:"autoUpdate"`
	// aderugy.fr's Supabase project, for signing in from the window (the
	// user's ranges). Public values: the site's own pages carry them.
	SupabaseURL string `json:"supabaseUrl"`
	SupabaseKey string `json:"supabaseKey"`
	// GameMode: while playing, PioSOLVER is stopped and every solver request
	// is refused (ErrGameMode), whoever asks: aderugy.fr, the window, Claude.
	// Switched from the window's title bar or the tray, never by the settings form.
	GameMode bool `json:"gameMode"`
}

func DefaultConfig() Config {
	return Config{
		PioPath:   `D:\Programs\PioSOLVER\PioSOLVER3-edge.exe`,
		SolvesDir: `D:\Poker\Solvers`,
		Port:      7878,
		AllowedOrigins: []string{
			"https://aderugy.fr",
			"https://www.aderugy.fr",
			"http://localhost:3000",
		},
		IdleMinutes: 15,
		PT4:         "postgres://aderugy_ro@localhost:5432/PT4%20DB",
		AutoUpdate:  true,
		SupabaseURL: "https://illxmtdqcecpqirraxou.supabase.co",
		SupabaseKey: "sb_publishable_Ej1MOtyRiZJ3As2w1qoXkA_M9n8oNT-",
	}
}

// DataDir is %APPDATA%\aderugy-desktop (or the platform's equivalent).
func DataDir() string {
	d, err := os.UserConfigDir()
	if err != nil {
		d = "."
	}
	return filepath.Join(d, "aderugy-desktop")
}

func DefaultConfigPath() string { return filepath.Join(DataDir(), "config.json") }

// legacyDirName is where the app kept its settings when it was called PioBridge.
const legacyDirName = "PioBridge"

// ImportLegacySettings copies the settings and the aderugy.fr sign-in from
// %APPDATA%\PioBridge on the first start under the new name (when the new
// folder doesn't exist yet). Logs and the window's storage stay behind; the
// old folder is left as it is. Returns the files copied.
func ImportLegacySettings() ([]string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return nil, nil
	}
	return importSettings(filepath.Join(base, legacyDirName), DataDir())
}

func importSettings(from, to string) ([]string, error) {
	if _, err := os.Stat(to); !errors.Is(err, os.ErrNotExist) {
		return nil, nil // already set up (or unreadable): never overwrite
	}
	if st, err := os.Stat(from); err != nil || !st.IsDir() {
		return nil, nil
	}
	if err := os.MkdirAll(to, 0o755); err != nil {
		return nil, err
	}
	var copied []string
	for _, name := range []string{"config.json", "account.json"} {
		b, err := os.ReadFile(filepath.Join(from, name))
		if err != nil {
			continue
		}
		if err := os.WriteFile(filepath.Join(to, name), b, 0o600); err != nil {
			return copied, err
		}
		copied = append(copied, name)
	}
	return copied, nil
}

// LoadConfig reads the config, creating it with defaults when missing.
func LoadConfig(path string) (Config, error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		c := DefaultConfig()
		return c, c.Save(path)
	}
	if err != nil {
		return DefaultConfig(), err
	}
	c := DefaultConfig()
	if err := json.Unmarshal(b, &c); err != nil {
		return DefaultConfig(), fmt.Errorf("config %s: %w", path, err)
	}
	return c, c.Validate()
}

func (c Config) Save(path string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(c, "", "  ")
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func (c Config) Validate() error {
	var errs []string
	if c.Port < 1024 || c.Port > 65535 {
		errs = append(errs, "port must be between 1024 and 65535")
	}
	if c.IdleMinutes < 0 {
		errs = append(errs, "idleMinutes must be ≥ 0")
	}
	if strings.TrimSpace(c.PioPath) == "" {
		errs = append(errs, "pioPath is empty")
	}
	if strings.TrimSpace(c.SolvesDir) == "" {
		errs = append(errs, "solvesDir is empty")
	}
	if strings.TrimSpace(c.PT4) != "" {
		if _, err := pt4.ParseDSN(c.PT4); err != nil {
			errs = append(errs, "PokerTracker 4 database: "+err.Error())
		}
	}
	for _, o := range c.AllowedOrigins {
		if !strings.HasPrefix(o, "http://") && !strings.HasPrefix(o, "https://") {
			errs = append(errs, fmt.Sprintf("origin %q must start with http:// or https://", o))
		}
	}
	if len(errs) > 0 {
		return errors.New(strings.Join(errs, "; "))
	}
	return nil
}

// OriginAllowed matches exactly, or a "https://*.example.com" wildcard on one
// subdomain level.
func (c Config) OriginAllowed(origin string) bool {
	origin = strings.TrimRight(origin, "/")
	for _, o := range c.AllowedOrigins {
		o = strings.TrimRight(o, "/")
		if strings.EqualFold(o, origin) {
			return true
		}
		if i := strings.Index(o, "://*."); i >= 0 {
			scheme, suffix := o[:i+3], o[i+4:] // "https://", ".example.com"
			if strings.HasPrefix(origin, scheme) && strings.HasSuffix(strings.ToLower(origin), strings.ToLower(suffix)) {
				sub := strings.TrimSuffix(origin[len(scheme):], suffix)
				if sub != "" && !strings.ContainsAny(sub, "./:") {
					return true
				}
			}
		}
	}
	return false
}
