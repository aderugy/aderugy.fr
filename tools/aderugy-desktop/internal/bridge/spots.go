package bridge

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"

	"aderugy.fr/aderugy-desktop/internal/account"
)

// Spot studies (the Spot page), kept on the aderugy.fr account in
// public.poker_spot_studies (migration 0035), own rows only:
//
//	GET    /app/spots        [{id, name, updated_at}], most recent first
//	GET    /app/spots/{id}   {id, name, data, updated_at}
//	PUT    /app/spots/{id}   {name, data}: create or replace; → {id, name, updated_at}
//	DELETE /app/spots/{id}
//
// The window picks the id (a UUID) when it creates a study, so a save never
// waits for the server to name it. data is the page's own model, stored as is.

const spotTable = "poker_spot_studies"

// maxSpotBytes: a study is a few KB; a big tree stays well under this.
const maxSpotBytes = 2 << 20

var uuidRe = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

func (a *App) spotRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /app/spots", a.appSpots)
	mux.HandleFunc("GET /app/spots/{id}", a.appSpot)
	mux.HandleFunc("PUT /app/spots/{id}", a.appSaveSpot)
	mux.HandleFunc("DELETE /app/spots/{id}", a.appDeleteSpot)
}

func (a *App) spotErr(w http.ResponseWriter, err error) {
	if errors.Is(err, account.ErrSignedOut) {
		writeErr(w, http.StatusUnauthorized, "signed_out", "Sign in to aderugy.fr (Settings) to save your spots")
		return
	}
	writeErr(w, http.StatusBadGateway, "spots", err.Error())
}

func spotID(w http.ResponseWriter, r *http.Request) (string, bool) {
	id := r.PathValue("id")
	if !uuidRe.MatchString(id) {
		writeErr(w, http.StatusBadRequest, "bad_id", "A spot id is a UUID")
		return "", false
	}
	return id, true
}

func writeRaw(w http.ResponseWriter, raw []byte) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(raw)
}

func (a *App) appSpots(w http.ResponseWriter, r *http.Request) {
	raw, err := a.acct.Rest(r.Context(), spotTable+"?select=id,name,updated_at&order=updated_at.desc")
	if err != nil {
		a.spotErr(w, err)
		return
	}
	writeRaw(w, raw)
}

// firstRow: PostgREST answers arrays; a row asked by id is its only element.
func firstRow(raw []byte) (json.RawMessage, bool) {
	var rows []json.RawMessage
	if json.Unmarshal(raw, &rows) != nil || len(rows) == 0 {
		return nil, false
	}
	return rows[0], true
}

func (a *App) appSpot(w http.ResponseWriter, r *http.Request) {
	id, ok := spotID(w, r)
	if !ok {
		return
	}
	raw, err := a.acct.Rest(r.Context(), spotTable+"?select=id,name,data,updated_at&id=eq."+id)
	if err != nil {
		a.spotErr(w, err)
		return
	}
	row, ok := firstRow(raw)
	if !ok {
		writeErr(w, http.StatusNotFound, "not_found", "No such spot")
		return
	}
	writeRaw(w, row)
}

type spotBody struct {
	Name string          `json:"name"`
	Data json.RawMessage `json:"data"`
}

// readSpotBody: the body of a PUT, checked before anything goes out.
func readSpotBody(w http.ResponseWriter, r *http.Request) (spotBody, bool) {
	var b spotBody
	raw, err := io.ReadAll(io.LimitReader(r.Body, maxSpotBytes+1))
	if err != nil || len(raw) > maxSpotBytes {
		writeErr(w, http.StatusRequestEntityTooLarge, "too_large", "This spot is too big to save")
		return b, false
	}
	if json.Unmarshal(raw, &b) != nil {
		writeErr(w, http.StatusBadRequest, "bad_json", "Expected {name, data}")
		return b, false
	}
	if d := bytes.TrimSpace(b.Data); len(d) == 0 || d[0] != '{' {
		writeErr(w, http.StatusBadRequest, "bad_data", "data must be a JSON object")
		return b, false
	}
	if r := []rune(b.Name); len(r) > 200 {
		b.Name = string(r[:200])
	}
	return b, true
}

func (a *App) appSaveSpot(w http.ResponseWriter, r *http.Request) {
	id, ok := spotID(w, r)
	if !ok {
		return
	}
	b, ok := readSpotBody(w, r)
	if !ok {
		return
	}
	row, _ := json.Marshal([]map[string]any{{"id": id, "name": b.Name, "data": b.Data}})
	raw, err := a.acct.RestDo(r.Context(), "POST", spotTable+"?on_conflict=id&select=id,name,updated_at",
		row, "resolution=merge-duplicates,return=representation")
	if err != nil {
		a.spotErr(w, err)
		return
	}
	saved, ok := firstRow(raw)
	if !ok {
		writeErr(w, http.StatusBadGateway, "spots", "aderugy.fr didn't return the saved spot")
		return
	}
	writeRaw(w, saved)
}

func (a *App) appDeleteSpot(w http.ResponseWriter, r *http.Request) {
	id, ok := spotID(w, r)
	if !ok {
		return
	}
	if _, err := a.acct.RestDo(r.Context(), "DELETE", spotTable+"?id=eq."+id, nil, ""); err != nil {
		a.spotErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
