package bridge

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"aderugy.fr/aderugy-desktop/internal/pt4"
)

// PokerTracker 4 endpoints. Read-only sessions with the role the user
// configured (aderugy_ro), except POST /pt4/notes which writes one player
// note in a READ WRITE transaction (it needs INSERT, UPDATE on notes), and
// POST /pt4/hand-tags which adds or removes one hand tag the same way.

func (a *App) pt4Status(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, a.pt4.Status())
}

func (a *App) pt4Players(w http.ResponseWriter, r *http.Request) {
	ps, err := a.pt4.Search(r.URL.Query().Get("q"), 25)
	if err != nil {
		writePT4Error(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"players": ps})
}

func (a *App) pt4Limits(w http.ResponseWriter, r *http.Request) {
	ls, err := a.pt4.Limits()
	if err != nil {
		writePT4Error(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"limits": ls})
}

// /pt4/hud?ids=1,2&limits=3,4&last=500&days=30
func (a *App) pt4HUD(w http.ResponseWriter, r *http.Request) {
	t0 := time.Now()
	q := r.URL.Query()
	ids, err := intList(q.Get("ids"), 40)
	if err != nil || len(ids) == 0 {
		writeErr(w, http.StatusBadRequest, "bad_ids", "ids: up to 40 player ids, comma separated")
		return
	}
	lim, err := intList(q.Get("limits"), 200)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "bad_limits", "limits: stake ids, comma separated")
		return
	}
	f := pt4.Filter{}
	for _, l := range lim {
		f.Limits = append(f.Limits, int16(l))
	}
	if n, err := strconv.Atoi(q.Get("last")); err == nil && n > 0 {
		f.LastHands = n
	}
	if d, err := strconv.ParseFloat(q.Get("days"), 64); err == nil && d > 0 {
		f.Since = time.Now().Add(-time.Duration(d * float64(24*time.Hour))).Unix()
	}
	huds, maxHand, err := a.pt4.HUDs(ids, f)
	if err != nil {
		writePT4Error(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"maxHand": maxHand, "players": huds, "ms": time.Since(t0).Milliseconds()})
}

func (a *App) pt4Verify(w http.ResponseWriter, r *http.Request) {
	ids, err := intList(r.URL.Query().Get("id"), 1)
	if err != nil || len(ids) != 1 {
		writeErr(w, http.StatusBadRequest, "bad_id", "id: one player id")
		return
	}
	rep, err := a.pt4.Verify(ids[0])
	if err != nil {
		writePT4Error(w, err)
		return
	}
	writeJSON(w, 200, rep)
}

// /pt4/notes?ids=1,2 → {notes: {"1": {...}}}; players without a note are absent.
func (a *App) pt4Notes(w http.ResponseWriter, r *http.Request) {
	ids, err := intList(r.URL.Query().Get("ids"), 40)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "bad_ids", "ids: up to 40 player ids, comma separated")
		return
	}
	notes, err := a.pt4.Notes(ids)
	if err != nil {
		writePT4Error(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"notes": notes})
}

// /pt4/autonotes?ids=1,2 → {autonotes: {"1": [...]}}; players without any are absent.
func (a *App) pt4AutoNotes(w http.ResponseWriter, r *http.Request) {
	ids, err := intList(r.URL.Query().Get("ids"), 40)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "bad_ids", "ids: up to 40 player ids, comma separated")
		return
	}
	notes, err := a.pt4.AutoNotes(ids)
	if err != nil {
		writePT4Error(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"autonotes": notes})
}

// POST /pt4/notes {player, color, text, expected} → {note}; 409 note_changed
// with the current note if PT4 changed it since `expected` (its date).
func (a *App) pt4SaveNote(w http.ResponseWriter, r *http.Request) {
	// A cross-site form can't send JSON without a preflight, and the guard
	// already refused origins not in the allow-list.
	if ct := r.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		writeErr(w, http.StatusUnsupportedMediaType, "bad_content_type", "JSON expected")
		return
	}
	var body struct {
		Player   int64  `json:"player"`
		Color    int    `json:"color"`
		Text     string `json:"text"`
		Expected string `json:"expected"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&body); err != nil || body.Player <= 0 {
		writeErr(w, http.StatusBadRequest, "bad_note", "player, color, text, expected")
		return
	}
	n, err := a.pt4.SaveNote(body.Player, body.Color, body.Text, body.Expected)
	var conflict pt4.NoteConflict
	switch {
	case errors.As(err, &conflict):
		writeJSON(w, http.StatusConflict, map[string]any{"error": "note_changed",
			"message": "This note was changed in PokerTracker meanwhile", "note": conflict.Current})
	case err != nil:
		if strings.Contains(err.Error(), "permission denied") {
			writeErr(w, http.StatusForbidden, "pt4_no_write",
				"The PT4 role can't write notes yet: GRANT INSERT, UPDATE ON public.notes TO aderugy_ro;")
			return
		}
		writePT4Error(w, err)
	default:
		a.Logf("pt4: note saved for player %d", body.Player)
		writeJSON(w, 200, map[string]any{"note": n})
	}
}

// POST /pt4/reload → {players}: drops every cached hand and HUD (after hands
// were deleted, re-imported or recalculated in PT4). Writes nothing to PT4.
func (a *App) pt4Reload(w http.ResponseWriter, r *http.Request) {
	// JSON only, like /pt4/notes: a cross-site form can't send it without a
	// preflight, which the guard refuses for unknown origins.
	if ct := r.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		writeErr(w, http.StatusUnsupportedMediaType, "bad_content_type", "JSON expected")
		return
	}
	n := a.pt4.Reload()
	a.Logf("pt4: cache reloaded (%d players dropped)", n)
	writeJSON(w, 200, map[string]any{"players": n})
}

// /pt4/verify-all?n=20: the check against cash_cache for the n players with
// the most hands, added up by stat (worst first). Takes a few seconds.
func (a *App) pt4VerifyAll(w http.ResponseWriter, r *http.Request) {
	n, _ := strconv.Atoi(r.URL.Query().Get("n"))
	rep, err := a.pt4.VerifyAll(n)
	if err != nil {
		writePT4Error(w, err)
		return
	}
	a.Logf("pt4: verify-all on %d players in %d ms", len(rep.Players), rep.Millis)
	w.Header().Set("Content-Disposition", `inline; filename="pt4-verify.json"`)
	writeJSON(w, 200, rep)
}

func writePT4Error(w http.ResponseWriter, err error) {
	if err == pt4.ErrNotConfigured {
		writeErr(w, http.StatusServiceUnavailable, "pt4_not_configured", "Set the PokerTracker 4 database in aderugy-desktop's settings")
		return
	}
	writeErr(w, http.StatusServiceUnavailable, "pt4_error", err.Error())
}

func intList(s string, maxN int) ([]int64, error) {
	var out []int64
	for _, p := range strings.Split(s, ",") {
		if p = strings.TrimSpace(p); p == "" {
			continue
		}
		n, err := strconv.ParseInt(p, 10, 64)
		if err != nil || n < 0 {
			return nil, strconv.ErrSyntax
		}
		out = append(out, n)
	}
	if len(out) > maxN {
		return nil, strconv.ErrRange
	}
	return out, nil
}

/* -------------------------------------------------------------- hand tags */

// /pt4/hand-tags → {tags: [{id, name, icon}]}: PT4's hand tags.
func (a *App) pt4HandTags(w http.ResponseWriter, r *http.Request) {
	tags, err := a.pt4.HandTags()
	if err != nil {
		writePT4Error(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"tags": tags})
}

// /pt4/hands/find?cards=39,22&at=2026-12-09T22:20:00&hours=6 → {hands}: the
// cash hands where a player held exactly these two cards (1…52, see
// pt4/tags.go) within ±hours of at (wall time, like PT4's date_played),
// nearest first.
func (a *App) pt4FindHands(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	cards, err := intList(q.Get("cards"), 2)
	if err != nil || len(cards) != 2 || !pt4.ValidCard(int(cards[0])) || !pt4.ValidCard(int(cards[1])) || cards[0] == cards[1] {
		writeErr(w, http.StatusBadRequest, "bad_cards", "cards: two different cards, 1…52, comma separated")
		return
	}
	hours := 6.0
	if h, err := strconv.ParseFloat(q.Get("hours"), 64); err == nil {
		hours = h
	}
	if hours <= 0 || hours > 24*7 {
		writeErr(w, http.StatusBadRequest, "bad_hours", "hours: 0 to 168")
		return
	}
	hands, err := a.pt4.FindHands(int(cards[0]), int(cards[1]), q.Get("at"), time.Duration(hours*float64(time.Hour)), 20)
	if err != nil {
		if strings.HasPrefix(err.Error(), "bad ") {
			writeErr(w, http.StatusBadRequest, "bad_query", err.Error())
			return
		}
		writePT4Error(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"hands": hands})
}

// POST /pt4/hand-tags {hand, tag, on} → {tags}: adds or removes one PT4 tag
// on a cash hand (it needs INSERT, DELETE on tags and UPDATE (flg_tag) on
// cash_hand_summary).
func (a *App) pt4SetHandTag(w http.ResponseWriter, r *http.Request) {
	if ct := r.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		writeErr(w, http.StatusUnsupportedMediaType, "bad_content_type", "JSON expected")
		return
	}
	var body struct {
		Hand int64 `json:"hand"`
		Tag  int64 `json:"tag"`
		On   bool  `json:"on"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 4<<10)).Decode(&body); err != nil || body.Hand <= 0 || body.Tag <= 0 {
		writeErr(w, http.StatusBadRequest, "bad_tag", "hand, tag, on")
		return
	}
	tags, err := a.pt4.SetHandTag(body.Hand, body.Tag, body.On)
	switch {
	case errors.Is(err, pt4.ErrNoHand), errors.Is(err, pt4.ErrNoTag):
		writeErr(w, http.StatusNotFound, "not_found", err.Error())
	case err != nil:
		if strings.Contains(err.Error(), "permission denied") {
			writeErr(w, http.StatusForbidden, "pt4_no_write",
				"The PT4 role can't write tags yet: GRANT INSERT, DELETE ON public.tags TO aderugy_ro; GRANT UPDATE (flg_tag) ON public.cash_hand_summary TO aderugy_ro;")
			return
		}
		writePT4Error(w, err)
	default:
		verb := "removed from"
		if body.On {
			verb = "added to"
		}
		a.Logf("pt4: tag %d %s hand %d", body.Tag, verb, body.Hand)
		writeJSON(w, 200, map[string]any{"tags": tags})
	}
}

/* ---------------------------------------------------------------- replayer */

// /pt4/hand?id=123 (PT4's id_hand) or ?no=<room's hand number> → the hand,
// its original history text and what PT4 knows about it (see pt4/replay.go).
func (a *App) pt4Hand(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	id, _ := strconv.ParseInt(q.Get("id"), 10, 64)
	no := strings.TrimSpace(q.Get("no"))
	if id <= 0 && no == "" {
		writeErr(w, http.StatusBadRequest, "bad_hand", "id: PT4's id_hand, or no: the room's hand number")
		return
	}
	h, err := a.pt4.Hand(id, no)
	switch {
	case errors.Is(err, pt4.ErrNoHand):
		writeErr(w, http.StatusNotFound, "not_found", "No such cash hand in the PT4 database")
	case err != nil:
		writePT4Error(w, err)
	default:
		writeJSON(w, 200, h)
	}
}

// POST /pt4/hands {refs: ["123", "20382316-165-1733482507"]} → {hands}: one
// summary per hand found, in the order asked (a read: POST because a pasted
// list can be long).
func (a *App) pt4HandList(w http.ResponseWriter, r *http.Request) {
	if ct := r.Header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		writeErr(w, http.StatusUnsupportedMediaType, "bad_content_type", "JSON expected")
		return
	}
	refs, err := readRefs(r)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "bad_hands", err.Error())
		return
	}
	hands, err := a.pt4.HandList(refs)
	if err != nil {
		writePT4Error(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"hands": hands})
}

// POST /pt4/sql {sql, max} → {columns, rows, truncated, ms}: one SELECT in a
// read-only transaction, for Claude (the MCP's pt4_query). Local programs
// only: refused to any web page (noOrigin).
func (a *App) pt4SQL(w http.ResponseWriter, r *http.Request) {
	var body struct {
		SQL string `json:"sql"`
		Max int    `json:"max"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "bad_sql", "sql, max")
		return
	}
	res, err := a.pt4.ReadOnly(body.SQL, body.Max, 30*time.Second)
	var pe *pt4.PGError
	switch {
	case errors.Is(err, pt4.ErrNotSelect):
		writeErr(w, http.StatusBadRequest, "not_select", err.Error())
	case errors.As(err, &pe):
		writeErr(w, http.StatusBadRequest, "sql_error", err.Error())
	case err != nil:
		writePT4Error(w, err)
	default:
		a.Logf("pt4: Claude query, %d rows in %d ms", len(res.Rows), res.Millis)
		writeJSON(w, 200, res)
	}
}
