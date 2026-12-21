package bridge

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	"aderugy.fr/aderugy-desktop/internal/pt4"
)

// Links that open hands in the window's Replayer page:
//
//	GET  /replay/<ids>    a link to click (Claude gives them): one id_hand or
//	                      hand number, or several separated by commas
//	POST /app/replay      {refs}: the same from the site ("Open in app")
//
// Either brings the window up and leaves the hands in a one-place mailbox,
// which the page empties (POST /app/replay/take, window only) when told to,
// and once when it loads: a link clicked before the page is ready isn't lost.

// SetReplay: how to tell the window's page that hands are waiting.
func (a *App) SetReplay(notify func()) { a.replayNotify = notify }

func parseRefs(list []string) ([]string, error) {
	refs := []string{}
	for _, s := range list {
		s = strings.TrimSpace(s)
		if s == "" {
			continue
		}
		if !pt4.ValidHandRef(s) {
			return nil, errors.New("hand ids or the room's hand numbers only")
		}
		refs = append(refs, s)
	}
	if len(refs) == 0 || len(refs) > pt4.MaxHandList {
		return nil, fmt.Errorf("1 to %d hands", pt4.MaxHandList)
	}
	return refs, nil
}

func readRefs(r *http.Request) ([]string, error) {
	var body struct {
		Refs []string `json:"refs"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&body); err != nil {
		return nil, errors.New("refs: a list of hand ids")
	}
	return parseRefs(body.Refs)
}

func (a *App) openReplay(refs []string) {
	a.replayMu.Lock()
	a.replayRefs = refs
	a.replayMu.Unlock()
	a.show()
	if a.replayNotify != nil {
		a.replayNotify()
	}
}

// replayLink answers a clicked link with a small page saying the hand is open
// in the app. Only a click (a top-level navigation) counts: a page can't
// bring the window up with an image, a frame or a script.
func (a *App) replayLink(w http.ResponseWriter, r *http.Request) {
	if d := r.Header.Get("Sec-Fetch-Dest"); d != "" && d != "document" {
		writeErr(w, http.StatusForbidden, "link_only", "Open this address as a link")
		return
	}
	refs, err := parseRefs(strings.Split(r.PathValue("refs"), ","))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "bad_hands", err.Error())
		return
	}
	if a.show == nil {
		writeErr(w, http.StatusNotFound, "no_window", "This aderugy-desktop has no window")
		return
	}
	a.openReplay(refs)
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	h.Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'")
	what := "Hand opened"
	if len(refs) > 1 {
		what = fmt.Sprintf("%d hands opened", len(refs))
	}
	_, _ = io.WriteString(w, `<!doctype html><meta charset="utf-8"><title>aderugy-desktop</title>
<style>:root{color-scheme:light dark}body{font:15px system-ui,sans-serif;display:grid;place-content:center;height:90vh;text-align:center}p{opacity:.6;margin:.4em}</style>
<b>`+what+` in aderugy-desktop</b><p>You can close this tab.</p>`)
}

func (a *App) replayFromSite(w http.ResponseWriter, r *http.Request) {
	// JSON only: a cross-site form can't send it without a preflight, which
	// the guard refuses for unknown origins.
	if ct := r.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		writeErr(w, http.StatusUnsupportedMediaType, "bad_content_type", "JSON expected")
		return
	}
	refs, err := readRefs(r)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "bad_hands", err.Error())
		return
	}
	if a.show == nil {
		writeErr(w, http.StatusNotFound, "no_window", "This aderugy-desktop has no window")
		return
	}
	a.openReplay(refs)
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// takeReplay hands the waiting hands to the window's page, once.
func (a *App) takeReplay(w http.ResponseWriter, r *http.Request) {
	a.replayMu.Lock()
	refs := a.replayRefs
	a.replayRefs = nil
	a.replayMu.Unlock()
	if refs == nil {
		refs = []string{}
	}
	writeJSON(w, 200, map[string]any{"refs": refs})
}
