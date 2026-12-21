package bridge

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestReplayLinks(t *testing.T) {
	a := newWindowApp(t)
	shown, told := 0, 0
	a.SetWindow(func() { shown++ }, func() bool { return true })
	a.SetReplay(func() { told++ })
	do := func(method, path, body string, head ...string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Host = "127.0.0.1:7878"
		for i := 0; i < len(head); i += 2 {
			req.Header.Set(head[i], head[i+1])
		}
		rec := httptest.NewRecorder()
		a.Handler().ServeHTTP(rec, req)
		return rec
	}
	take := func() []any {
		_, out := appDo(t, a, "POST", "/app/replay/take", "{}")
		return out["refs"].([]any)
	}

	// A link clicked from another site (claude.ai) opens the window.
	rec := do("GET", "/replay/123,20382316-165-1733482507", "", "Sec-Fetch-Site", "cross-site", "Sec-Fetch-Dest", "document")
	if rec.Code != 200 || shown != 1 || told != 1 || !strings.Contains(rec.Body.String(), "2 hands opened") {
		t.Fatalf("link: %d shown %d told %d %s", rec.Code, shown, told, rec.Body)
	}
	if refs := take(); len(refs) != 2 || refs[0] != "123" {
		t.Fatalf("waiting: %v", refs)
	}
	if refs := take(); len(refs) != 0 {
		t.Fatalf("taken twice: %v", refs)
	}

	// Not a click, not ids: nothing moves.
	for _, r := range []*httptest.ResponseRecorder{
		do("GET", "/replay/123", "", "Sec-Fetch-Dest", "image"),
		do("GET", "/replay/123", "", "Sec-Fetch-Dest", "iframe"),
		do("GET", "/replay/%3Cscript%3E", ""),
		do("GET", "/replay/,", ""),
		do("GET", "/replay/"+strings.TrimSuffix(strings.Repeat("1,", 501), ","), ""),
		do("POST", "/app/replay", `{"refs":["1"]}`, "Origin", "https://evil.example", "Content-Type", "application/json"),
		do("POST", "/app/replay", `{"refs":["1"]}`, "Origin", "https://aderugy.fr", "Content-Type", "text/plain"),
		do("POST", "/app/replay/take", `{}`), // the window's only
	} {
		if r.Code < 400 {
			t.Errorf("accepted: %d %s", r.Code, r.Body)
		}
	}
	if shown != 1 || len(take()) != 0 {
		t.Fatalf("a refused request opened the window")
	}

	// The site's button.
	rec = do("POST", "/app/replay", `{"refs":["7"]}`, "Origin", "https://aderugy.fr", "Content-Type", "application/json")
	if rec.Code != 200 || shown != 2 || len(take()) != 1 {
		t.Fatalf("site: %d shown %d", rec.Code, shown)
	}
}
