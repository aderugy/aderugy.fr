package bridge

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"

	"aderugy.fr/aderugy-desktop/internal/account"
)

// Trainer trees: the user's saves cut down by the window to their flop and a
// few turns, kept on the aderugy.fr account (public.poker_trainer_trees,
// migration 0037) to be trained on from a phone. A trainer group has one tree
// per save:
//
//	GET    /app/trees/{group}         [{id, group_name, file, board, turns, stamp, bytes, updated_at}]
//	PUT    /app/trees/{group}         {name, file, board, turns, stamp, data}: create or replace the save's tree; → its row
//	PATCH  /app/trees/{group}         {name}: the group's new name
//	DELETE /app/trees/{group}/{id}    one tree
//
// data is the window's gzipped tree in base64 (src/lib/trainer/savedTree.ts).

const (
	treeTable = "poker_trainer_trees"
	treeCols  = "id,group_name,file,board,turns,stamp,bytes,updated_at"
	// maxTreeBytes: what the table takes. All 49 turns of a big tree stay under.
	maxTreeBytes = 8_000_000
)

var base64Re = regexp.MustCompile(`^[A-Za-z0-9+/]+={0,2}$`)

func (a *App) treeRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /app/trees/{group}", a.appTrees)
	mux.HandleFunc("PUT /app/trees/{group}", a.appSaveTree)
	mux.HandleFunc("PATCH /app/trees/{group}", a.appRenameTrees)
	mux.HandleFunc("DELETE /app/trees/{group}/{id}", a.appDeleteTree)
}

func treeErr(w http.ResponseWriter, err error) {
	if errors.Is(err, account.ErrSignedOut) {
		writeErr(w, http.StatusUnauthorized, "signed_out", "Sign in to aderugy.fr (Settings) to train on your phone")
		return
	}
	writeErr(w, http.StatusBadGateway, "trees", err.Error())
}

func pathUUID(w http.ResponseWriter, r *http.Request, name string) (string, bool) {
	id := r.PathValue(name)
	if !uuidRe.MatchString(id) {
		writeErr(w, http.StatusBadRequest, "bad_id", "A "+name+" is a UUID")
		return "", false
	}
	return id, true
}

func cut(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n])
	}
	return s
}

func (a *App) appTrees(w http.ResponseWriter, r *http.Request) {
	group, ok := pathUUID(w, r, "group")
	if !ok {
		return
	}
	raw, err := a.acct.Rest(r.Context(), treeTable+"?select="+treeCols+"&group_id=eq."+group)
	if err != nil {
		treeErr(w, err)
		return
	}
	writeRaw(w, raw)
}

func (a *App) appSaveTree(w http.ResponseWriter, r *http.Request) {
	group, ok := pathUUID(w, r, "group")
	if !ok {
		return
	}
	const room = 8192 // the rest of the body
	raw, err := io.ReadAll(io.LimitReader(r.Body, maxTreeBytes+room+1))
	if err != nil || len(raw) > maxTreeBytes+room {
		writeErr(w, http.StatusRequestEntityTooLarge, "too_large", "This tree is over 8 MB: pick fewer turns")
		return
	}
	var b struct{ Name, File, Board, Turns, Stamp, Data string }
	if json.Unmarshal(raw, &b) != nil || b.File == "" || !base64Re.MatchString(b.Data) {
		writeErr(w, http.StatusBadRequest, "bad_data", "Expected {name, file, board, turns, stamp, data}")
		return
	}
	row, _ := json.Marshal([]map[string]any{{
		"group_id": group, "group_name": cut(b.Name, 200), "file": b.File, "board": b.Board, "turns": b.Turns, "stamp": b.Stamp, "data": b.Data,
	}})
	out, err := a.acct.RestDo(r.Context(), "POST", treeTable+"?on_conflict=user_id,group_id,file&select="+treeCols,
		row, "resolution=merge-duplicates,return=representation")
	if err != nil {
		treeErr(w, err)
		return
	}
	saved, ok := firstRow(out)
	if !ok {
		writeErr(w, http.StatusBadGateway, "trees", "aderugy.fr didn't return the saved tree")
		return
	}
	writeRaw(w, saved)
}

func (a *App) appRenameTrees(w http.ResponseWriter, r *http.Request) {
	group, ok := pathUUID(w, r, "group")
	if !ok {
		return
	}
	var b struct{ Name string }
	if json.NewDecoder(io.LimitReader(r.Body, 8192)).Decode(&b) != nil {
		writeErr(w, http.StatusBadRequest, "bad_data", "Expected {name}")
		return
	}
	row, _ := json.Marshal(map[string]string{"group_name": cut(b.Name, 200)})
	if _, err := a.acct.RestDo(r.Context(), "PATCH", treeTable+"?group_id=eq."+group, row, "return=minimal"); err != nil {
		treeErr(w, err)
		return
	}
	writeRaw(w, []byte(`{"ok":true}`))
}

func (a *App) appDeleteTree(w http.ResponseWriter, r *http.Request) {
	group, ok := pathUUID(w, r, "group")
	if !ok {
		return
	}
	id, ok := pathUUID(w, r, "id")
	if !ok {
		return
	}
	q := url.Values{"group_id": {"eq." + group}, "id": {"eq." + id}}
	if _, err := a.acct.RestDo(r.Context(), "DELETE", treeTable+"?"+q.Encode(), nil, "return=minimal"); err != nil {
		treeErr(w, err)
		return
	}
	writeRaw(w, []byte(`{"ok":true}`))
}
