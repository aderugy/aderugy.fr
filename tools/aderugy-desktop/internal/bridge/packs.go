package bridge

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"

	"aderugy.fr/aderugy-desktop/internal/account"
)

// Trainer packs: hands the window dealt ahead on the user's saves, sent to the
// aderugy.fr account (public.poker_trainer_packs, migration 0036) to be played
// on a phone:
//
//	PUT /app/packs/{id}   {name, hands, data}: create or replace; → {id, updated_at, bytes}
//
// id is the trainer group's own, so sending a group again replaces its pack.
// data is the window's gzipped hands in base64 (src/lib/trainer/pack.ts).

// maxPackBytes: what the table takes; a pack of 200 hands is far under.
const maxPackBytes = 2_000_000

var base64Re = regexp.MustCompile(`^[A-Za-z0-9+/]+={0,2}$`)

func (a *App) appSavePack(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !uuidRe.MatchString(id) {
		writeErr(w, http.StatusBadRequest, "bad_id", "A pack id is a UUID")
		return
	}
	const room = 4096 // the rest of the body
	raw, err := io.ReadAll(io.LimitReader(r.Body, maxPackBytes+room+1))
	if err != nil || len(raw) > maxPackBytes+room {
		writeErr(w, http.StatusRequestEntityTooLarge, "too_large", "This pack is too big to send")
		return
	}
	var b struct {
		Name  string `json:"name"`
		Hands int    `json:"hands"`
		Data  string `json:"data"`
	}
	if json.Unmarshal(raw, &b) != nil || b.Hands < 1 || !base64Re.MatchString(b.Data) {
		writeErr(w, http.StatusBadRequest, "bad_data", "Expected {name, hands, data}")
		return
	}
	if n := []rune(b.Name); len(n) > 200 {
		b.Name = string(n[:200])
	}
	row, _ := json.Marshal([]map[string]any{{"id": id, "name": b.Name, "hands": b.Hands, "data": b.Data}})
	out, err := a.acct.RestDo(r.Context(), "POST", "poker_trainer_packs?on_conflict=id&select=id,updated_at,bytes",
		row, "resolution=merge-duplicates,return=representation")
	if err != nil {
		if errors.Is(err, account.ErrSignedOut) {
			writeErr(w, http.StatusUnauthorized, "signed_out", "Sign in to aderugy.fr (Settings) to send hands to your phone")
			return
		}
		writeErr(w, http.StatusBadGateway, "packs", err.Error())
		return
	}
	saved, ok := firstRow(out)
	if !ok {
		writeErr(w, http.StatusBadGateway, "packs", "aderugy.fr didn't return the saved pack")
		return
	}
	writeRaw(w, saved)
}
