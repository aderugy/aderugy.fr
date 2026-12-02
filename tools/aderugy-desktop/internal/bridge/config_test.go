package bridge

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func TestImportSettings(t *testing.T) {
	dir := t.TempDir()
	from, to := filepath.Join(dir, "PioBridge"), filepath.Join(dir, "aderugy-desktop")
	_ = os.MkdirAll(filepath.Join(from, "webview"), 0o755)
	for name, body := range map[string]string{"config.json": `{"port":7878}`, "account.json": `{"email":"a"}`, "bridge.log": "x"} {
		if err := os.WriteFile(filepath.Join(from, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	got, err := importSettings(from, to)
	if err != nil || !reflect.DeepEqual(got, []string{"config.json", "account.json"}) {
		t.Fatalf("first import = %v, %v", got, err)
	}
	if b, _ := os.ReadFile(filepath.Join(to, "config.json")); string(b) != `{"port":7878}` {
		t.Fatalf("config.json = %q", b)
	}
	for _, name := range []string{"bridge.log", "webview"} {
		if _, err := os.Stat(filepath.Join(to, name)); !os.IsNotExist(err) {
			t.Fatalf("%s should stay behind", name)
		}
	}

	// The new folder exists now: never again, even if the old one changes.
	_ = os.WriteFile(filepath.Join(from, "config.json"), []byte(`{"port":1}`), 0o644)
	if got, err := importSettings(from, to); err != nil || got != nil {
		t.Fatalf("second import = %v, %v", got, err)
	}
	if b, _ := os.ReadFile(filepath.Join(to, "config.json")); string(b) != `{"port":7878}` {
		t.Fatalf("config.json overwritten: %q", b)
	}

	// No old folder: nothing to do.
	if got, err := importSettings(filepath.Join(dir, "missing"), filepath.Join(dir, "fresh")); err != nil || got != nil {
		t.Fatalf("no legacy folder = %v, %v", got, err)
	}
}
