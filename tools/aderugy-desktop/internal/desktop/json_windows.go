//go:build windows

package desktop

import (
	"encoding/json"
	"io"
	"net/http"

	"aderugy.fr/aderugy-desktop/internal/jsonsafe"
)

func writeJSON(w http.ResponseWriter, status int, v any) {
	body, err := jsonsafe.Marshal(v)
	if err != nil {
		status = http.StatusInternalServerError
		body, _ = json.Marshal(map[string]string{"error": "encode", "message": "aderugy-desktop couldn't encode its answer: " + err.Error()})
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write(append(body, '\n'))
}

func decode(r *http.Request, v any) error {
	return json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(v)
}
