package bridge

import (
	"crypto/subtle"
	_ "embed"
	"encoding/json"
	"errors"
	"html/template"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"aderugy.fr/aderugy-desktop/internal/jsonsafe"
	"aderugy.fr/aderugy-desktop/internal/upi"
)

// Handler is the full HTTP surface:
//
//	GET  /api/health                         bridge + solver state (no Origin needed)
//	GET  /api/files?dir=                     folders and .cfr files under the solves folder
//	GET  /api/tree?file=                     loads a save; board, pot, stack, info, root ranges
//	GET  /api/hand-order                     the 1326 combos in solver order
//	GET  /api/node?file=&id=                 a node and its children
//	GET  /api/decision?file=&id=&stats=1     strategy + range (+ equity, EV, EV per action)
//	GET  /pt4/status                         PokerTracker 4 database state (see pt4.go)
//	GET  /pt4/players?q=                     search players
//	GET  /pt4/limits                         stakes with hands
//	GET  /pt4/hud?ids=&limits=&last=&days=   HUDs of players
//	GET  /pt4/verify?id=                     a player's stats vs PT4's cash_cache
//	GET  /pt4/verify-all?n=20                the same for the n most-played players, by stat
//	GET  /pt4/notes?ids=                     PT4 player notes
//	POST /pt4/notes                          save one (the only write; see pt4.go)
//	POST /pt4/reload                         forget the cached hands, read PT4 again
//	GET  /pt4/autonotes?ids=                 PT4's auto-generated notes (read-only)
//	GET  /pt4/hand-tags                      PT4's hand tags
//	GET  /pt4/hands/find?cards=&at=&hours=   hands by exact hole cards around a time
//	POST /pt4/hand-tags                      add or remove a tag on a hand (writes; see pt4.go)
//	GET  /pt4/hand?id= | ?no=                one cash hand and its history, for the replayer
//	POST /pt4/hands                          summaries of a list of hands, for the replayer
//	POST /pt4/sql                            one read-only SELECT, local programs only (Claude's MCP)
//	GET  /replay/<ids>                       a link: opens hands in the window's Replayer (replay.go)
//	POST /app/replay                         the same, asked by the site
//	GET  /                                   status page (same origin only)
//	GET  /api/status                         data for the status page (same origin only)
//	POST /settings, /restart, /update        status page forms (same origin + token)
//
// Only GET requests from the site: they need no CORS preflight.
func (a *App) Handler() http.Handler {
	mux := http.NewServeMux()
	a.apiRoutes(mux)
	mux.HandleFunc("GET /api/status", a.sameOrigin(a.statusJSON))
	mux.HandleFunc("GET /{$}", a.sameOrigin(a.statusPage))
	mux.HandleFunc("POST /settings", a.sameOrigin(a.formGuard(a.saveSettings)))
	mux.HandleFunc("POST /restart", a.sameOrigin(a.formGuard(a.restart)))
	mux.HandleFunc("POST /update", a.sameOrigin(a.formGuard(a.checkUpdate)))
	// A second aderugy-desktop.exe started by the user asks this one to show its
	// window. No browser can send it: their cross-site POSTs carry an Origin.
	mux.HandleFunc("POST /app/show", a.noOrigin(a.showWindow))
	mux.HandleFunc("GET /replay/{refs}", a.replayLink)
	mux.HandleFunc("POST /app/replay", a.replayFromSite)
	// Solve jobs (jobs.go): local programs only (the MCP server), never a
	// browser — a site can't start minutes of solving on this PC.
	mux.HandleFunc("POST /jobs/plan", a.noOrigin(a.jobPlan))
	mux.HandleFunc("POST /jobs/solve", a.noOrigin(a.jobStart))
	mux.HandleFunc("POST /jobs/script", a.noOrigin(a.jobScript))
	mux.HandleFunc("GET /jobs", a.noOrigin(a.jobList))
	mux.HandleFunc("GET /jobs/{id}", a.noOrigin(a.jobGet))
	mux.HandleFunc("POST /jobs/{id}/cancel", a.noOrigin(a.jobCancel))
	// Supabase sends the browser back here after signing in (account.go).
	mux.HandleFunc("GET /auth/callback", a.authCallback)
	return a.guard(mux)
}

// apiRoutes: what the site and the desktop window both use.
func (a *App) apiRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/health", a.health)
	mux.HandleFunc("GET /api/files", a.files)
	mux.HandleFunc("GET /api/tree", a.tree)
	mux.HandleFunc("GET /api/hand-order", a.handOrder)
	mux.HandleFunc("GET /api/node", a.node)
	mux.HandleFunc("GET /api/decision", a.decision)
	mux.HandleFunc("GET /api/runouts", a.runouts)
	mux.HandleFunc("GET /pt4/status", a.pt4Status)
	mux.HandleFunc("GET /pt4/players", a.pt4Players)
	mux.HandleFunc("GET /pt4/limits", a.pt4Limits)
	mux.HandleFunc("GET /pt4/hud", a.pt4HUD)
	mux.HandleFunc("GET /pt4/verify", a.pt4Verify)
	mux.HandleFunc("GET /pt4/verify-all", a.pt4VerifyAll)
	mux.HandleFunc("GET /pt4/notes", a.pt4Notes)
	mux.HandleFunc("POST /pt4/notes", a.pt4SaveNote)
	mux.HandleFunc("POST /pt4/reload", a.pt4Reload)
	mux.HandleFunc("GET /pt4/autonotes", a.pt4AutoNotes)
	mux.HandleFunc("GET /pt4/hand-tags", a.pt4HandTags)
	mux.HandleFunc("GET /pt4/hands/find", a.pt4FindHands)
	mux.HandleFunc("POST /pt4/hand-tags", a.pt4SetHandTag)
	mux.HandleFunc("GET /pt4/hand", a.pt4Hand)
	mux.HandleFunc("POST /pt4/hands", a.pt4HandList)
	mux.HandleFunc("POST /pt4/sql", a.noOrigin(a.pt4SQL))
}

/* ---------------------------------------------------------------- guards */

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (w *statusWriter) WriteHeader(s int) { w.status = s; w.ResponseWriter.WriteHeader(s) }

// guard: Host check (DNS rebinding), CORS allow-list, Private Network Access
// preflight, request log.
func (a *App) guard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t0 := time.Now()
		sw := &statusWriter{ResponseWriter: w, status: 200}
		defer func() {
			if strings.HasPrefix(r.URL.Path, "/api/status") {
				return // the status page polls it; not worth logging
			}
			path := r.URL.RequestURI()
			if u, err := url.QueryUnescape(path); err == nil {
				path = u
			}
			a.record(ReqLog{Time: t0, Method: r.Method, Path: path, Origin: r.Header.Get("Origin"),
				Status: sw.status, Duration: time.Since(t0).Milliseconds()})
		}()

		if !a.hostAllowed(r.Host) {
			writeErr(sw, http.StatusMisdirectedRequest, "bad_host", "Unexpected Host header")
			return
		}
		origin := r.Header.Get("Origin")
		if origin != "" && origin != a.selfOrigin(r) {
			if !a.Config().OriginAllowed(origin) {
				writeErr(sw, http.StatusForbidden, "origin_not_allowed",
					"This site is not in aderugy-desktop's allowed origins: "+origin)
				return
			}
			h := sw.Header()
			h.Set("Access-Control-Allow-Origin", origin)
			h.Add("Vary", "Origin")
			h.Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
			h.Set("Access-Control-Allow-Headers", "Content-Type")
			h.Set("Access-Control-Max-Age", "600")
			if r.Header.Get("Access-Control-Request-Private-Network") == "true" {
				h.Set("Access-Control-Allow-Private-Network", "true")
			}
		}
		if r.Method == http.MethodOptions {
			sw.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(sw, r)
	})
}

func (a *App) hostAllowed(host string) bool {
	h, p, err := net.SplitHostPort(host)
	if err != nil {
		return false
	}
	if p != strconv.Itoa(a.Config().Port) && (a.addr == "" || p != portOf(a.addr)) {
		return false
	}
	return h == "127.0.0.1" || h == "localhost" || h == "::1"
}

func portOf(addr string) string {
	_, p, _ := net.SplitHostPort(addr)
	return p
}

func (a *App) selfOrigin(r *http.Request) string { return "http://" + r.Host }

// sameOrigin: only the status page itself (no Origin, or its own origin) and
// never a cross-site navigation.
func (a *App) sameOrigin(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		o := r.Header.Get("Origin")
		if (o != "" && o != a.selfOrigin(r)) || r.Header.Get("Sec-Fetch-Site") == "cross-site" {
			writeErr(w, http.StatusForbidden, "same_origin_only", "Only the aderugy-desktop status page can use this")
			return
		}
		next(w, r)
	}
}

func (a *App) formGuard(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseForm(); err != nil ||
			subtle.ConstantTimeCompare([]byte(r.PostForm.Get("token")), []byte(a.token)) != 1 {
			writeErr(w, http.StatusForbidden, "bad_token", "Reload the status page and try again")
			return
		}
		next(w, r)
	}
}

/* --------------------------------------------------------------- helpers */

type apiError struct {
	Status  int
	Code    string
	Message string
}

func (e *apiError) Error() string { return e.Message }

func writeJSON(w http.ResponseWriter, status int, v any) {
	// Encode before writing the status, NaN / Inf turned into null (or 0):
	// an encoding error must not leave a 200 with an empty body.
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

func writeErr(w http.ResponseWriter, status int, code, msg string) {
	writeJSON(w, status, map[string]string{"error": code, "message": msg})
}

func writeError(w http.ResponseWriter, err error) {
	var ae *apiError
	var se *SolverError
	switch {
	case errors.As(err, &ae):
		writeErr(w, ae.Status, ae.Code, ae.Message)
	case errors.Is(err, ErrOutsideRoot):
		writeErr(w, http.StatusForbidden, "forbidden_path", err.Error())
	case errors.Is(err, ErrNotCfr):
		writeErr(w, http.StatusBadRequest, "not_cfr", err.Error())
	case errors.Is(err, ErrNotFound):
		writeErr(w, http.StatusNotFound, "not_found", err.Error())
	case errors.Is(err, ErrGameMode):
		writeErr(w, http.StatusLocked, "game_mode", "Game mode is on in aderugy-desktop: PioSOLVER is off until it is turned off")
	case errors.Is(err, ErrSolving):
		writeErr(w, http.StatusConflict, "solving", err.Error())
	case errors.Is(err, ErrPioMissing):
		writeErr(w, http.StatusServiceUnavailable, "pio_missing", "PioSOLVER executable not found — check the path in aderugy-desktop settings")
	case errors.As(err, &se):
		writeErr(w, http.StatusUnprocessableEntity, "solver_error", se.Error())
	case errors.Is(err, upi.ErrExited), errors.Is(err, upi.ErrTimeout):
		writeErr(w, http.StatusServiceUnavailable, "solver_unavailable", err.Error())
	default:
		writeErr(w, http.StatusInternalServerError, "internal", err.Error())
	}
}

func (a *App) cfrParam(r *http.Request) (abs, rel string, err error) {
	root := a.Config().SolvesDir
	abs, err = ResolveCfr(root, r.URL.Query().Get("file"))
	if err != nil {
		return "", "", err
	}
	return abs, RelPath(root, abs), nil
}

func idParam(r *http.Request) (string, error) {
	id := r.URL.Query().Get("id")
	if id == "" {
		id = "r:0"
	}
	if !ValidNodeID(id) {
		return "", &apiError{http.StatusBadRequest, "bad_node_id", "Invalid node id: " + id}
	}
	return id, nil
}

/* ------------------------------------------------------------- endpoints */

func (a *App) health(w http.ResponseWriter, r *http.Request) {
	cfg := a.Config()
	writeJSON(w, 200, map[string]any{
		"bridge":    "aderugy-desktop",
		"version":   a.Version,
		"status":    a.m.Status(),
		"solvesDir": cfg.SolvesDir,
		"pioPath":   cfg.PioPath,
		"gameMode":  cfg.GameMode,
	})
}

type fileEntry struct {
	Name     string    `json:"name"`
	Path     string    `json:"path"` // relative to the solves folder, forward slashes
	Kind     string    `json:"kind"` // dir · cfr
	Size     int64     `json:"size,omitempty"`
	Modified time.Time `json:"modified"`
}

func (a *App) files(w http.ResponseWriter, r *http.Request) {
	root := a.Config().SolvesDir
	dir, err := ResolveDir(root, r.URL.Query().Get("dir"))
	if err != nil {
		writeError(w, err)
		return
	}
	ents, err := os.ReadDir(dir)
	if err != nil {
		writeError(w, err)
		return
	}
	out := []fileEntry{}
	for _, e := range ents {
		name := e.Name()
		if strings.HasPrefix(name, ".") || strings.HasPrefix(name, "$") {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		abs := filepath.Join(dir, name)
		switch {
		case e.IsDir():
			out = append(out, fileEntry{Name: name, Path: RelPath(root, abs), Kind: "dir", Modified: info.ModTime()})
		case strings.EqualFold(filepath.Ext(name), ".cfr"):
			out = append(out, fileEntry{Name: name, Path: RelPath(root, abs), Kind: "cfr", Size: info.Size(), Modified: info.ModTime()})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Kind != out[j].Kind {
			return out[i].Kind == "dir"
		}
		return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
	})
	writeJSON(w, 200, map[string]any{"dir": RelPath(root, dir), "entries": out})
}

func (a *App) tree(w http.ResponseWriter, r *http.Request) {
	abs, rel, err := a.cfrParam(r)
	if err != nil {
		writeError(w, err)
		return
	}
	var resp map[string]any
	err = a.m.Do(abs, func(s *Session) error {
		root, err := s.Node("r")
		if err != nil {
			return err
		}
		first, err := s.Node("r:0")
		if err != nil {
			return err
		}
		info, err := s.TreeInfo()
		if err != nil {
			return err
		}
		stack, err := s.EffectiveStack()
		if err != nil {
			return err
		}
		// Ranges at the first decision = the starting ranges (nothing played yet).
		oop, err := s.Range("OOP", "r:0")
		if err != nil {
			return err
		}
		ip, err := s.Range("IP", "r:0")
		if err != nil {
			return err
		}
		resp = map[string]any{
			"file":           rel,
			"board":          root.Board,
			"root":           root,
			"first":          first,
			"effectiveStack": stack,
			// The save's date (Unix ms) when it was loaded: it changes when the
			// file is solved or saved again.
			"modified": s.m.fileMod.UnixMilli(),
			"info":     info,
			// The #Board# line is written by the solving script and can be
			// wrong (the same line for every board of a batch).
			"infoBoardMatches": strings.Join(strings.Fields(info["Board"]), " ") == strings.Join(root.Board, " "),
			"ranges":           map[string]Floats{"oop": oop, "ip": ip},
		}
		return nil
	})
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, 200, resp)
}

func (a *App) handOrder(w http.ResponseWriter, r *http.Request) {
	var hands []string
	err := a.m.Do("", func(s *Session) (err error) {
		hands, err = s.HandOrder()
		return err
	})
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"hands": hands})
}

func (a *App) node(w http.ResponseWriter, r *http.Request) {
	abs, rel, err := a.cfrParam(r)
	if err != nil {
		writeError(w, err)
		return
	}
	id, err := idParam(r)
	if err != nil {
		writeError(w, err)
		return
	}
	var resp map[string]any
	err = a.m.Do(abs, func(s *Session) error {
		n, err := s.Node(id)
		if err != nil {
			return err
		}
		kids, err := s.Children(id)
		if err != nil {
			return err
		}
		resp = map[string]any{"file": rel, "node": n, "children": kids}
		return nil
	})
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, 200, resp)
}

type decisionStats struct {
	Unit          string   `json:"unit"` // chips, as the solver gives them
	Equity        Floats   `json:"equity"`
	EquityWeights Floats   `json:"equityWeights"`
	EquityTotal   float64  `json:"equityTotal"`
	EV            Floats   `json:"ev"`
	EVWeights     Floats   `json:"evWeights"`
	ChildEV       []Floats `json:"childEv"` // one per child (action), null if unavailable
	// With villain=1: the other player's equity at this node.
	VillainEquity        Floats   `json:"villainEquity,omitempty"`
	VillainEquityWeights Floats   `json:"villainEquityWeights,omitempty"`
	VillainEquityTotal   *float64 `json:"villainEquityTotal,omitempty"`
	// And the other player's EV at this node.
	VillainEV        Floats   `json:"villainEv,omitempty"`
	VillainEVWeights Floats   `json:"villainEvWeights,omitempty"`
	Notes            []string `json:"notes"`
}

type decisionResp struct {
	File         string         `json:"file"`
	Node         NodeInfo       `json:"node"`
	Children     []NodeInfo     `json:"children"`
	Player       string         `json:"player"`
	Strategy     []Floats       `json:"strategy"` // one row per child, 1326 values each
	Range        Floats         `json:"range"`
	VillainRange Floats         `json:"villainRange,omitempty"`
	GlobalFreq   *float64       `json:"globalFreq,omitempty"`
	Stats        *decisionStats `json:"stats,omitempty"`
	Millis       int64          `json:"ms"`
}

func (a *App) decision(w http.ResponseWriter, r *http.Request) {
	t0 := time.Now()
	abs, rel, err := a.cfrParam(r)
	if err != nil {
		writeError(w, err)
		return
	}
	id, err := idParam(r)
	if err != nil {
		writeError(w, err)
		return
	}
	q := r.URL.Query()
	withStats, withVillain, allowResolve := q.Get("stats") == "1", q.Get("villain") == "1", q.Get("resolve") == "1"

	var resp decisionResp
	err = a.m.Do(abs, func(s *Session) error {
		n, err := s.Node(id)
		if err != nil {
			return err
		}
		if n.Player == "" {
			return &apiError{http.StatusBadRequest, "not_a_decision", id + " is a " + n.Type + ", not a decision"}
		}
		if !n.Solved && !allowResolve {
			return &apiError{http.StatusConflict, "not_in_save",
				"This node (" + id + ") is not in the save: its card was dealt at an unsolved split (a river of a no_rivers save), the solver would re-solve it on the fly"}
		}
		kids, err := s.Children(id)
		if err != nil {
			return err
		}
		strat, err := s.Strategy(id, len(kids))
		if err != nil {
			return err
		}
		rng, err := s.Range(n.Player, id)
		if err != nil {
			return err
		}
		resp = decisionResp{File: rel, Node: n, Children: kids, Player: n.Player, Strategy: strat[:len(kids)], Range: rng}
		other := "IP"
		if n.Player == "IP" {
			other = "OOP"
		}
		if withVillain {
			if resp.VillainRange, err = s.Range(other, id); err != nil {
				return err
			}
		}
		if f, err := s.GlobalFreq(id); err == nil {
			resp.GlobalFreq = &f
		} else if !isSolverErr(err) {
			return err
		}
		if !withStats {
			return nil
		}
		st := &decisionStats{Unit: "chips", Notes: []string{}}
		if st.Equity, st.EquityWeights, st.EquityTotal, err = s.Equity(n.Player, id); err != nil {
			return err
		}
		if st.EV, st.EVWeights, err = s.EV(n.Player, id, n.Pot.Invested(n.Player)); err != nil {
			return err
		}
		if withVillain {
			eq, w, total, err := s.Equity(other, id)
			switch {
			case err == nil:
				st.VillainEquity, st.VillainEquityWeights, st.VillainEquityTotal = eq, w, &total
			case isSolverErr(err):
				st.Notes = append(st.Notes, "villain equity: "+err.Error())
			default:
				return err
			}
			ev, w, err := s.EV(other, id, n.Pot.Invested(other))
			switch {
			case err == nil:
				st.VillainEV, st.VillainEVWeights = ev, w
			case isSolverErr(err):
				st.Notes = append(st.Notes, "villain EV: "+err.Error())
			default:
				return err
			}
		}
		st.ChildEV = make([]Floats, len(kids))
		for i, k := range kids {
			if k.Last == "f" {
				// Folding wins no part of the pot: EV 0 for every combo in
				// range (see Session.EV for the basis).
				z := make(Floats, len(st.EV))
				for h, e := range st.EV {
					if e != e { // NaN: combo not in range
						z[h] = e
					}
				}
				st.ChildEV[i] = z
				continue
			}
			// Same basis as the decision's EV: what was in before the action,
			// not after it, so that EV = Σ strategy × EV(action).
			v, _, err := s.EV(n.Player, k.ID, n.Pot.Invested(n.Player))
			switch {
			case err == nil:
				st.ChildEV[i] = v
			case isSolverErr(err):
				st.Notes = append(st.Notes, k.ID+": "+err.Error())
			default:
				return err
			}
		}
		resp.Stats = st
		return nil
	})
	if err != nil {
		writeError(w, err)
		return
	}
	resp.Millis = time.Since(t0).Milliseconds()
	writeJSON(w, 200, resp)
}

/* --------------------------------------------------------------- runouts */

// One card dealt at a split node, summed up: both players' equity and EV
// over their ranges there, and how often the player to act takes each option.
type runoutCard struct {
	Card string   `json:"card"`
	Node NodeInfo `json:"node"`
	// With after=: the card's own node (the pot when the street started).
	Dealt    *NodeInfo  `json:"dealt,omitempty"`
	Children []NodeInfo `json:"children"`
	// Average frequency of each child (option) over the actor's range.
	Strategy Floats `json:"strategy,omitempty"`
	// With combos=1: each child's frequency for every combo (one row of 1326
	// per child, solver hand order) and the actor's range there — the spread
	// of a hand's strategy over the cards. 4 significant digits.
	Combos *runoutCombos `json:"combos,omitempty"`
	// Solver's equity total (0–1) and EV averaged with calc_ev's weights
	// (chips), by player: "OOP", "IP".
	Equity map[string]*float64 `json:"equity"`
	EV     map[string]*float64 `json:"ev"`
	Notes  []string            `json:"notes"`
}

type runoutCombos struct {
	Strategy []Floats4 `json:"strategy"`
	Range    Floats4   `json:"range"`
}

type runoutsResp struct {
	File   string       `json:"file"`
	Node   NodeInfo     `json:"node"`
	Cards  []runoutCard `json:"cards"`
	Millis int64        `json:"ms"`
}

// mean averages values over weights, skipping NaN values; nil when nothing counts.
func mean(values, weights Floats) *float64 {
	sum, w := 0.0, 0.0
	for h, v := range values {
		if h >= len(weights) || v != v || weights[h] != weights[h] || weights[h] <= 0 {
			continue
		}
		sum += v * weights[h]
		w += weights[h]
	}
	if w <= 0 {
		return nil
	}
	x := sum / w
	return &x
}

// runouts sums up every card of a split node (the turn or river cards after
// a betting round): the aggregated report used to pick the runouts to study.
func (a *App) runouts(w http.ResponseWriter, r *http.Request) {
	t0 := time.Now()
	abs, rel, err := a.cfrParam(r)
	if err != nil {
		writeError(w, err)
		return
	}
	id, err := idParam(r)
	if err != nil {
		writeError(w, err)
		return
	}
	// after: the same line below every card (e.g. "c" = the first player
	// checked), to see a later node of the street on every runout.
	after := r.URL.Query().Get("after")
	// resolve=1: cards the save doesn't hold (rivers of a no_rivers save) are
	// read anyway — the solver re-solves each one on the fly (about 1 s each),
	// as PioViewer does.
	allowResolve := r.URL.Query().Get("resolve") == "1"
	withCombos := r.URL.Query().Get("combos") == "1"
	if after != "" && !ValidNodeID("r:"+after) {
		writeError(w, &apiError{http.StatusBadRequest, "bad_node_id", "Invalid line after the card: " + after})
		return
	}
	var resp runoutsResp
	err = a.m.Do(abs, func(s *Session) error {
		n, err := s.Node(id)
		if err != nil {
			return err
		}
		if n.Type != "SPLIT_NODE" {
			return &apiError{http.StatusBadRequest, "not_a_split", id + " is a " + n.Type + ", not where cards are dealt"}
		}
		if err := s.LoadAll(); err != nil {
			return err
		}
		kids, err := s.Children(id)
		if err != nil {
			return err
		}
		resp = runoutsResp{File: rel, Node: n, Cards: []runoutCard{}}
		for _, k := range kids {
			c := runoutCard{Card: k.Last, Node: k, Children: []NodeInfo{}, Equity: map[string]*float64{}, EV: map[string]*float64{}, Notes: []string{}}
			resolved := !k.Solved && allowResolve
			if resolved {
				k.Solved = true
				c.Node = k
				c.Notes = append(c.Notes, "re-solved on the fly (not in the save)")
			}
			if after != "" && k.Solved {
				t, err := s.Node(k.ID + ":" + after)
				switch {
				case err == nil:
					dealt := k
					c.Dealt = &dealt
					if resolved {
						t.Solved = true
					}
					k, c.Node = t, t
				case isSolverErr(err):
					c.Notes = append(c.Notes, "no such line on this card: "+err.Error())
					c.Node.Solved = false
					resp.Cards = append(resp.Cards, c)
					continue
				default:
					return err
				}
			}
			if !k.Solved {
				c.Notes = append(c.Notes, "not in the save")
				resp.Cards = append(resp.Cards, c)
				continue
			}
			for _, p := range []string{"OOP", "IP"} {
				if _, _, total, err := s.Equity(p, k.ID); err == nil {
					// NaN when the player never reaches this line on this card.
					if !math.IsNaN(total) && !math.IsInf(total, 0) {
						t := total
						c.Equity[p] = &t
					}
				} else if isSolverErr(err) {
					c.Notes = append(c.Notes, p+" equity: "+err.Error())
				} else {
					return err
				}
				if ev, wts, err := s.EV(p, k.ID, k.Pot.Invested(p)); err == nil {
					c.EV[p] = mean(ev, wts)
				} else if isSolverErr(err) {
					c.Notes = append(c.Notes, p+" EV: "+err.Error())
				} else {
					return err
				}
			}
			if k.Player != "" && k.Children > 0 {
				if c.Children, err = s.Children(k.ID); err != nil {
					return err
				}
				strat, err := s.Strategy(k.ID, len(c.Children))
				if err != nil {
					return err
				}
				rng, err := s.Range(k.Player, k.ID)
				if err != nil {
					return err
				}
				c.Strategy = make(Floats, len(c.Children))
				for i := range c.Children {
					if f := mean(strat[i], rng); f != nil {
						c.Strategy[i] = *f
					}
				}
				if withCombos {
					cc := &runoutCombos{Strategy: make([]Floats4, len(c.Children)), Range: Floats4(rng)}
					for i := range c.Children {
						cc.Strategy[i] = Floats4(strat[i])
					}
					c.Combos = cc
				}
			}
			resp.Cards = append(resp.Cards, c)
		}
		return nil
	})
	if err != nil {
		writeError(w, err)
		return
	}
	resp.Millis = time.Since(t0).Milliseconds()
	writeJSON(w, 200, resp)
}

/* ----------------------------------------------------------- status page */

//go:embed status.html
var statusHTML string

var statusTmpl = template.Must(template.New("status").Parse(statusHTML))

func (a *App) statusPage(w http.ResponseWriter, r *http.Request) {
	cfg := a.Config()
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Frame-Options", "DENY")
	w.Header().Set("Content-Security-Policy", "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'")
	_ = statusTmpl.Execute(w, map[string]any{
		"Version": a.Version,
		"Token":   a.token,
		"Config":  cfg,
		"Origins": strings.Join(cfg.AllowedOrigins, "\n"),
		"Flash":   r.URL.Query().Get("msg"),
	})
}

func (a *App) statusJSON(w http.ResponseWriter, r *http.Request) {
	a.logMu.Lock()
	reqs := append([]ReqLog{}, a.reqs...)
	tail := append([]string{}, a.logTail...)
	a.logMu.Unlock()
	for i, j := 0, len(reqs)-1; i < j; i, j = i+1, j-1 {
		reqs[i], reqs[j] = reqs[j], reqs[i]
	}
	writeJSON(w, 200, map[string]any{
		"version":  a.Version,
		"status":   a.m.Status(),
		"requests": reqs,
		"log":      tail,
		"pt4":      a.pt4.Status(),
		"update":   a.UpdateStatus(),
		"gameMode": a.Config().GameMode,
	})
}

func (a *App) saveSettings(w http.ResponseWriter, r *http.Request) {
	c := a.Config()
	c.PioPath = strings.TrimSpace(r.PostForm.Get("pioPath"))
	c.SolvesDir = strings.TrimSpace(r.PostForm.Get("solvesDir"))
	if p, err := strconv.Atoi(strings.TrimSpace(r.PostForm.Get("port"))); err == nil {
		c.Port = p
	}
	if m, err := strconv.Atoi(strings.TrimSpace(r.PostForm.Get("idleMinutes"))); err == nil {
		c.IdleMinutes = m
	}
	c.PT4 = strings.TrimSpace(r.PostForm.Get("pt4"))
	c.AutoUpdate = r.PostForm.Get("autoUpdate") == "on"
	c.AllowedOrigins = nil
	for _, o := range strings.Split(r.PostForm.Get("allowedOrigins"), "\n") {
		if o = strings.TrimSpace(o); o != "" {
			c.AllowedOrigins = append(c.AllowedOrigins, o)
		}
	}
	msg, err := a.SaveConfig(c)
	if err != nil {
		msg = "Not saved: " + err.Error()
	}
	http.Redirect(w, r, "/?msg="+urlEscape(msg), http.StatusSeeOther)
}

func (a *App) restart(w http.ResponseWriter, r *http.Request) {
	a.m.Stop("restart from the status page")
	http.Redirect(w, r, "/?msg="+urlEscape("Solver stopped; it restarts on the next request."), http.StatusSeeOther)
}

func (a *App) checkUpdate(w http.ResponseWriter, r *http.Request) {
	msg := "Checking for updates… a newer version installs right away and aderugy-desktop restarts."
	if !a.CheckNow() {
		msg = "Can't check now (a local build, or a check is already running)."
	}
	http.Redirect(w, r, "/?msg="+urlEscape(msg), http.StatusSeeOther)
}

func urlEscape(s string) string { return template.URLQueryEscaper(s) }
