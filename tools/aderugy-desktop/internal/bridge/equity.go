package bridge

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"

	"aderugy.fr/aderugy-desktop/internal/equity"
)

// equityBody is POST /app/equity's request.
type equityBody struct {
	// Players: one range per player, as Pio or Flopzilla write them; a hand
	// ("AhKh") is a range of one combo.
	Players []string `json:"players"`
	Board   string   `json:"board"`
	Dead    string   `json:"dead"`
	// Method: "auto" (default), "exact" or "montecarlo".
	Method string `json:"method"`
	// MaxMs caps a Monte Carlo run (default 3000, at most 60000).
	MaxMs int `json:"maxMs"`
	// TargetStdErr: Monte Carlo stops at this standard error (default 0.0005).
	TargetStdErr float64 `json:"targetStdErr"`
	// Detail: equity of every combo, not only of every hand class.
	Detail bool `json:"detail"`
}

// appEquity: POST /app/equity — all-in equities of hands and ranges, two to
// ten players, any board (internal/equity).
func (a *App) appEquity(w http.ResponseWriter, r *http.Request) {
	var body equityBody
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body); err != nil {
		writeErr(w, http.StatusBadRequest, "bad_json", `Expected {"players": ["AhKh", "QQ+,AKs"], "board": "Ks7d2c"}`)
		return
	}
	spot := equity.Spot{}
	for i, p := range body.Players {
		rg, err := equity.ParseRange(p)
		if err != nil {
			writeErr(w, http.StatusUnprocessableEntity, "bad_range", fmt.Sprintf("Player %d: %v", i+1, err))
			return
		}
		spot.Ranges = append(spot.Ranges, rg)
	}
	var err error
	if spot.Board, err = equity.ParseCards(body.Board); err != nil {
		writeErr(w, http.StatusUnprocessableEntity, "bad_board", "Board: "+err.Error())
		return
	}
	if spot.Dead, err = equity.ParseCards(body.Dead); err != nil {
		writeErr(w, http.StatusUnprocessableEntity, "bad_dead", "Dead cards: "+err.Error())
		return
	}
	opts := equity.Options{
		Method:       body.Method,
		MaxDuration:  time.Duration(min(max(body.MaxMs, 0), 60000)) * time.Millisecond,
		TargetStdErr: body.TargetStdErr,
	}
	res, err := equity.Calculate(r.Context(), spot, opts)
	if err != nil {
		code := "bad_spot"
		if errors.Is(err, equity.ErrNoDeal) {
			code = "no_deal"
		}
		writeErr(w, http.StatusUnprocessableEntity, code, err.Error())
		return
	}
	if !body.Detail {
		for i := range res.Players {
			res.Players[i].Detail = nil
		}
	}
	writeJSON(w, 200, res)
}
