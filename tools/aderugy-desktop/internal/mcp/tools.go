package mcp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// Tools are the MCP tools, each a GET on the running aderugy-desktop's API
// (bridge.Handler), summarised.
type Tools struct {
	Base    string // http://127.0.0.1:7878
	Client  *http.Client
	Version string // this MCP server's build, compared with the running app's

	mu        sync.Mutex
	handOrder []string
}

func NewTools(base string) *Tools {
	return &Tools{Base: strings.TrimRight(base, "/"), Client: &http.Client{Timeout: 3 * time.Minute}}
}

type toolDef struct {
	Name        string         `json:"name"`
	Title       string         `json:"title"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
	Annotations map[string]any `json:"annotations"`
	run         func(t *Tools, ctx context.Context, args map[string]any) (any, error)
}

func obj(props map[string]any, required ...string) map[string]any {
	s := map[string]any{"type": "object", "properties": props, "additionalProperties": false}
	if len(required) > 0 {
		s["required"] = required
	}
	return s
}

var (
	fileProp = map[string]any{"type": "string",
		"description": `Save (.cfr) relative to the solves folder, forward slashes, e.g. "BB vs BTN/Second souffle/8h5d3d.cfr" (from pio_list_files)`}
	idProp = map[string]any{"type": "string",
		"description": `PioSOLVER node id, e.g. "r:0" (first decision), "r:0:c:b45", "r:0:c:c:As"`}
	readOnly = map[string]any{"readOnlyHint": true, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false}
	// Starting a solve writes a new save and takes the solver for minutes;
	// it never overwrites anything.
	solveHints  = map[string]any{"readOnlyHint": false, "destructiveHint": false, "idempotentHint": false, "openWorldHint": false}
	streetProps = map[string]any{"type": "object", "additionalProperties": false, "properties": map[string]any{
		"oopBets":   map[string]any{"type": "array", "items": map[string]any{"type": "number"}, "description": "OOP bet sizes, % of the pot"},
		"ipBets":    map[string]any{"type": "array", "items": map[string]any{"type": "number"}, "description": "IP bet sizes, % of the pot"},
		"oopRaises": map[string]any{"type": "array", "items": map[string]any{"type": "number"}, "description": "OOP raise sizes, multiples of the bet faced (3 = 3x)"},
		"ipRaises":  map[string]any{"type": "array", "items": map[string]any{"type": "number"}, "description": "IP raise sizes, multiples of the bet faced"},
	}}
	specProps = map[string]any{
		"name":     map[string]any{"type": "string", "description": `Save name, without .cfr (letters, digits, spaces, ( ) _ . + -). Saved as "Claude/<name>.cfr" in the solves folder; never overwrites (" (2)" added)`},
		"board":    map[string]any{"type": "string", "description": `"As7s2h4c": 3 cards = tree from the flop, 4 = from the turn, 5 = river only`},
		"oopRange": map[string]any{"type": "string", "description": `OOP range at the start of the tree, PioSOLVER syntax: "AA,AKs,AKo:0.5,99-66,A9s+,AsKh"`},
		"ipRange":  map[string]any{"type": "string", "description": "IP range at the start of the tree, same syntax"},
		"pot":      map[string]any{"type": "integer", "description": "Chips in the pot at the start of the tree, NL1000 scale: 1 bb = 10 chips (e.g. a single-raised pot BTN 2.5bb vs BB call = 55)"},
		"stack":    map[string]any{"type": "integer", "description": "Effective stack left at the start of the tree, chips, NL1000 scale: 1 bb = 10 chips (100 bb deep preflop = 1000)"},
		"rakePct": map[string]any{"type": "number",
			"description": "Rake, % of the final pot (with rakeCap). Leave out for no rake. If the user did not say, ask whether to use the NL100 default: 5.5 % capped at 40 chips (4 bb)"},
		"rakeCap": map[string]any{"type": "integer", "description": "Rake cap in chips (NL1000 scale: 40 = 4 bb). Required with rakePct"},
		"accuracyPct": map[string]any{"type": "number",
			"description": "Stop when the exploitability is at most this % of the starting pot. Use 0.25 in a single-raised pot (the default) and 0.1 in a 3bet pot or bigger, unless the user asks otherwise"},
		"maxMinutes": map[string]any{"type": "integer", "description": "Stop after this long anyway (default 20, max 180)"},
		"tree": map[string]any{"type": "object", "additionalProperties": false,
			"description": "Betting tree; leave out for the defaults (flop 33/75, turn OOP 50/100 IP 33/75/150, river 33/75/150, raises 3x, all-in over 67 % of the stack, at most 3 bets a street). Any street left out keeps its defaults.",
			"properties": map[string]any{
				"flop": streetProps, "turn": streetProps, "river": streetProps,
				"allinThresholdPct": map[string]any{"type": "number", "description": "A bet putting in more than this % of the stack left becomes all-in (default 67)"},
				"allinBelowPots":    map[string]any{"type": "number", "description": "All-in also offered when the stack left is at most this many pots (default 2.5)"},
				"maxBetsPerStreet":  map[string]any{"type": "integer", "description": "Bets + raises per street (default 3)"},
			}},
	}
)

// batchProps: a spec whose board may be replaced by a list of boards (one
// tree each, named "<name> <board>"), plus buildOnly.
var batchProps = func() map[string]any {
	m := map[string]any{}
	for k, v := range specProps {
		m[k] = v
	}
	m["board"] = map[string]any{"type": "string", "description": `One board, as in pio_solve_plan; leave out when boards is given`}
	m["boards"] = map[string]any{"type": "array", "maxItems": 200, "items": map[string]any{"type": "string"},
		"description": `Several boards (e.g. a flop subset): one tree each, same ranges and settings, named "<name> <board>"`}
	m["buildOnly"] = map[string]any{"type": "boolean", "description": "Build and save the trees without solving them"}
	return m
}()

var defs = []toolDef{
	{
		Name:        "pio_status",
		Title:       "PioSOLVER status",
		Description: "Whether aderugy-desktop is running, the solver's state (idle, ready, busy, game_mode…), the save loaded, the PioSOLVER version and the solves folder.",
		InputSchema: obj(map[string]any{}),
		run:         (*Tools).status,
	},
	{
		Name:        "pio_list_files",
		Title:       "List PioSOLVER saves",
		Description: "Folders and .cfr saves in a folder of the solves folder (the root when dir is empty), with size and date.",
		InputSchema: obj(map[string]any{"dir": map[string]any{"type": "string", "description": "Folder relative to the solves folder; empty = the root"}}),
		run:         (*Tools).listFiles,
	},
	{
		Name:  "pio_tree_info",
		Title: "Read a save's setup",
		Description: "Loads a save and returns its setup: board, starting pot, effective stack, the tree info lines (ranges, bet sizes, rake… as the solving script wrote them), " +
			"the number of combos in each starting range, and the first decision with its actions.",
		InputSchema: obj(map[string]any{"file": fileProp}, "file"),
		run:         (*Tools).treeInfo,
	},
	{
		Name:        "pio_node",
		Title:       "Read a node",
		Description: "A node of a save (type, who acts, board, pot) and its children: the actions at a decision, the cards at a chance node.",
		InputSchema: obj(map[string]any{"file": fileProp, "id": idProp}, "file", "id"),
		run:         (*Tools).node,
	},
	{
		Name:  "pio_decision_summary",
		Title: "Summarise a decision",
		Description: "The solver's strategy at a decision, summarised over the acting player's range: each action's frequency, combos and EV, the range's equity and EV, " +
			"how often the line is reached. With hands (e.g. [\"AKs\", \"QQ\", \"T9o\"]), the action mix and EV of those hands too. EVs are in chips.",
		InputSchema: obj(map[string]any{
			"file": fileProp,
			"id":   idProp,
			"hands": map[string]any{"type": "array", "maxItems": 30, "items": map[string]any{"type": "string"},
				"description": `Hand classes for detail: pairs "QQ", suited "AKs", offsuit "AKo"`},
		}, "file", "id"),
		run: (*Tools).decisionSummary,
	},
	{
		Name:  "pio_solve_plan",
		Title: "Plan a solve",
		Description: "Checks a solve spec and builds its tree WITHOUT running anything: combos in each range, tree size (decisions, lines), the sizes used, the accuracy in chips. " +
			"Use it before pio_solve_start and show the plan to the user. Amounts on the NL1000 scale (1 bb = 10 chips). " +
			"If the user did not say whether there is rake, ask them first whether to apply the NL100 default (rakePct 5.5, rakeCap 40 = 4 bb).",
		InputSchema: obj(specProps, "name", "board", "oopRange", "ipRange", "pot", "stack"),
		run:         (*Tools).solvePlan,
	},
	{
		Name:  "pio_solve_start",
		Title: "Start a solve",
		Description: "Builds the tree in PioSOLVER, solves it until the accuracy or the time limit, saves it as Claude/<name>.cfr in the solves folder. Returns a job at once: " +
			"follow it with pio_job (every 30–60 s is enough). If a job is already running it waits its turn (state queued). While a job runs, PioSOLVER answers nothing else (reads get 'busy solving'). Refused in game mode. Rake only if rakePct and rakeCap are given (ask the user first when they did not say; NL100 default 5.5 % capped at 40 chips).",
		InputSchema: obj(specProps, "name", "board", "oopRange", "ipRange", "pot", "stack"),
		Annotations: solveHints,
		run:         (*Tools).solveStart,
	},
	{
		Name:  "pio_tree_build",
		Title: "Build a tree without solving",
		Description: "Builds the tree in PioSOLVER and saves it unsolved as Claude/<name>.cfr (to open in PioSOLVER, check, or solve later). Same spec as pio_solve_plan. " +
			"Returns a job (follow it with pio_job); it queues behind running solves. Refused in game mode.",
		InputSchema: obj(specProps, "name", "board", "oopRange", "ipRange", "pot", "stack"),
		Annotations: solveHints,
		run:         (*Tools).treeBuild,
	},
	{
		Name:  "pio_solve_queue",
		Title: "Queue several solves",
		Description: "Plans every tree first (nothing is queued if one is invalid), then queues one job per board: they run one after the other, unattended, each saved as Claude/<name> <board>.cfr. " +
			"Use it for a flop subset or a list of spots; give the total size to the user first (pio_solve_plan on one board gives the per-tree size). " +
			"While the queue runs, reads answer 'busy solving': read the saves once their jobs are done (pio_job without id lists them). Refused in game mode.",
		InputSchema: obj(batchProps, "name", "oopRange", "ipRange", "pot", "stack"),
		Annotations: solveHints,
		run:         (*Tools).solveQueue,
	},
	{
		Name:  "pio_solve_script",
		Title: "Write a PioSOLVER script",
		Description: "Writes a PioSOLVER script (.txt of UPI commands, in Claude/scripts/ of the solves folder) that builds, solves (unless buildOnly) and saves each tree, for the user to run in PioSOLVER themselves. " +
			"Nothing runs. Same arguments as pio_solve_queue plus scriptName. In the script a solve stops at the accuracy only (no time limit).",
		InputSchema: obj(withProp(batchProps, "scriptName", map[string]any{"type": "string", "description": "Script file name, without .txt"}),
			"scriptName", "name", "oopRange", "ipRange", "pot", "stack"),
		Annotations: solveHints,
		run:         (*Tools).solveScript,
	},
	{
		Name:        "pio_job",
		Title:       "Follow a solve",
		Description: "A job's state (queued · running · done · failed · cancelled), place in the queue, phase, time solved, exploitability now and its target, warnings, and the save to read when done. Without id: the recent jobs and how many are queued.",
		InputSchema: obj(map[string]any{"id": map[string]any{"type": "string", "description": "Job id from pio_solve_start; empty = list the recent jobs"}}),
		run:         (*Tools).job,
	},
	{
		Name:        "pio_job_cancel",
		Title:       "Cancel a solve",
		Description: "Stops a running job (PioSOLVER is stopped and nothing is saved) or takes a queued one out of the queue. The other queued jobs go on.",
		InputSchema: obj(map[string]any{"id": map[string]any{"type": "string", "description": "Job id"}}, "id"),
		Annotations: map[string]any{"readOnlyHint": false, "destructiveHint": true, "idempotentHint": true, "openWorldHint": false},
		run:         (*Tools).jobCancel,
	},
}

func (t *Tools) List() []toolDef {
	out := make([]toolDef, len(defs))
	for i, d := range defs {
		if d.Annotations == nil {
			d.Annotations = readOnly
		}
		d.Description = strings.ReplaceAll(d.Description, appURL, t.Base)
		out[i] = d
	}
	return out
}

func (t *Tools) Has(name string) bool {
	for _, d := range defs {
		if d.Name == name {
			return true
		}
	}
	return false
}

func (t *Tools) Call(ctx context.Context, name string, raw json.RawMessage) (any, error) {
	args := map[string]any{}
	if len(raw) > 0 && string(raw) != "null" {
		if err := json.Unmarshal(raw, &args); err != nil {
			return nil, fmt.Errorf("arguments: %v", err)
		}
	}
	for _, d := range defs {
		if d.Name == name {
			return d.run(t, ctx, args)
		}
	}
	return nil, fmt.Errorf("unknown tool %s", name)
}

/* ----------------------------------------------------------------- bridge */

// BridgeError is an error answer of the bridge ({error, message}).
type BridgeError struct {
	Status  int
	Code    string
	Message string
}

func (e *BridgeError) Error() string {
	switch e.Code {
	case "solving":
		return "PioSOLVER is busy with a solve job: follow it with pio_job, and read saves once it is done."
	case "game_mode":
		return "Game mode is on in aderugy-desktop: PioSOLVER is off while the user plays. Don't retry; it is switched off from the app's title bar or tray."
	case "pio_missing":
		return "aderugy-desktop can't find PioSOLVER: the path in its settings is wrong (" + e.Message + ")"
	}
	return fmt.Sprintf("aderugy-desktop: %s (%s, HTTP %d)", e.Message, e.Code, e.Status)
}

// ErrNotRunning: nothing answers on the bridge's port.
var ErrNotRunning = errors.New("aderugy-desktop isn't running (nothing answers on its port): start it from the Start menu, then try again")

func (t *Tools) get(ctx context.Context, path string, q url.Values, out any) error {
	u := t.Base + path
	if len(q) > 0 {
		u += "?" + q.Encode()
	}
	return t.do(ctx, http.MethodGet, u, nil, out)
}

func (t *Tools) post(ctx context.Context, path string, body any, out any) error {
	b, err := json.Marshal(body)
	if err != nil {
		return err
	}
	return t.do(ctx, http.MethodPost, t.Base+path, b, out)
}

func (t *Tools) do(ctx context.Context, method, u string, body []byte, out any) error {
	var rd io.Reader
	if body != nil {
		rd = strings.NewReader(string(body))
	}
	req, err := http.NewRequestWithContext(ctx, method, u, rd)
	if err != nil {
		return err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := t.Client.Do(req)
	if err != nil {
		var op *net.OpError
		if errors.As(err, &op) && op.Op == "dial" {
			return ErrNotRunning
		}
		return fmt.Errorf("aderugy-desktop: %w", err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, 64<<20))
	if err != nil {
		return err
	}
	if res.StatusCode != http.StatusOK && res.StatusCode != http.StatusAccepted {
		var e struct{ Error, Message string }
		_ = json.Unmarshal(data, &e)
		if e.Error == "" {
			e.Error, e.Message = "http_error", strings.TrimSpace(string(data))
		}
		return &BridgeError{Status: res.StatusCode, Code: e.Error, Message: e.Message}
	}
	return json.Unmarshal(data, out)
}

func str(args map[string]any, key string) string {
	s, _ := args[key].(string)
	return strings.TrimSpace(s)
}

func need(args map[string]any, keys ...string) error {
	for _, k := range keys {
		if str(args, k) == "" {
			return fmt.Errorf("%s is required", k)
		}
	}
	return nil
}

/* ------------------------------------------------------------------ tools */

func (t *Tools) status(ctx context.Context, _ map[string]any) (any, error) {
	var h struct {
		Version   string `json:"version"`
		SolvesDir string `json:"solvesDir"`
		PioPath   string `json:"pioPath"`
		GameMode  bool   `json:"gameMode"`
		Status    struct {
			State      string   `json:"state"`
			Message    string   `json:"message"`
			File       string   `json:"file"`
			Board      []string `json:"board"`
			PioVersion string   `json:"pioVersion"`
		} `json:"status"`
	}
	if err := t.get(ctx, "/api/health", nil, &h); err != nil {
		return nil, err
	}
	out := map[string]any{
		"app":         "aderugy-desktop " + h.Version,
		"solverState": h.Status.State,
		"gameMode":    h.GameMode,
		"solvesDir":   h.SolvesDir,
		"pioPath":     h.PioPath,
	}
	if h.Status.Message != "" {
		out["message"] = h.Status.Message
	}
	if t.Version != "" && h.Version != "" && t.Version != h.Version {
		out["mcpOutdated"] = fmt.Sprintf("This MCP server is version %s but the app is %s: the tools Claude sees may lack new fields. "+
			"Tell the user to quit and restart Claude Desktop (it keeps running the old aderugy-desktop.exe --mcp after an update).", t.Version, h.Version)
	}
	if h.Status.File != "" {
		out["loaded"] = map[string]any{"file": h.Status.File, "board": strings.Join(h.Status.Board, " ")}
	}
	if h.Status.PioVersion != "" {
		out["pioVersion"] = h.Status.PioVersion
	}
	if h.GameMode {
		out["note"] = "Game mode is on: every solver tool is refused until the user switches it off."
	}
	return out, nil
}

func (t *Tools) listFiles(ctx context.Context, args map[string]any) (any, error) {
	var r struct {
		Dir     string `json:"dir"`
		Entries []struct {
			Name     string    `json:"name"`
			Path     string    `json:"path"`
			Kind     string    `json:"kind"`
			Size     int64     `json:"size"`
			Modified time.Time `json:"modified"`
		} `json:"entries"`
	}
	if err := t.get(ctx, "/api/files", url.Values{"dir": {str(args, "dir")}}, &r); err != nil {
		return nil, err
	}
	var dirs []string
	var saves []map[string]any
	for _, e := range r.Entries {
		if e.Kind == "dir" {
			dirs = append(dirs, e.Path)
			continue
		}
		saves = append(saves, map[string]any{
			"file":     e.Path,
			"sizeMB":   math.Round(float64(e.Size)/1e5) / 10,
			"modified": e.Modified.Format("2006-01-02 15:04"),
		})
	}
	return map[string]any{"dir": r.Dir, "folders": nonNil(dirs), "saves": nonNilMaps(saves)}, nil
}

func (t *Tools) treeInfo(ctx context.Context, args map[string]any) (any, error) {
	if err := need(args, "file"); err != nil {
		return nil, err
	}
	file := str(args, "file")
	var r struct {
		File             string                `json:"file"`
		Board            []string              `json:"board"`
		Root             node                  `json:"root"`
		First            node                  `json:"first"`
		EffectiveStack   float64               `json:"effectiveStack"`
		Info             map[string]string     `json:"info"`
		InfoBoardMatches bool                  `json:"infoBoardMatches"`
		Ranges           struct{ OOP, IP vec } `json:"ranges"`
	}
	if err := t.get(ctx, "/api/tree", url.Values{"file": {file}}, &r); err != nil {
		return nil, err
	}
	out := map[string]any{
		"file":           r.File,
		"board":          strings.Join(r.Board, " "),
		"startingPot":    r.Root.Pot.total(),
		"effectiveStack": r.EffectiveStack,
		"unit":           "chips",
		"rangeCombos":    map[string]float64{"OOP": round(r.Ranges.OOP.sum(), 1), "IP": round(r.Ranges.IP.sum(), 1)},
		"treeInfo":       compactInfo(r.Info),
	}
	if !r.InfoBoardMatches {
		out["note"] = "The tree info's #Board# line doesn't match the save's real board (the solving script wrote it for another board); trust \"board\"."
	}
	var n struct {
		Node     node   `json:"node"`
		Children []node `json:"children"`
	}
	if err := t.get(ctx, "/api/node", url.Values{"file": {file}, "id": {r.First.ID}}, &n); err != nil {
		return nil, err
	}
	out["firstDecision"] = describeNode(n.Node, n.Children)
	return out, nil
}

func (t *Tools) node(ctx context.Context, args map[string]any) (any, error) {
	if err := need(args, "file", "id"); err != nil {
		return nil, err
	}
	var n struct {
		File     string `json:"file"`
		Node     node   `json:"node"`
		Children []node `json:"children"`
	}
	if err := t.get(ctx, "/api/node", url.Values{"file": {str(args, "file")}, "id": {str(args, "id")}}, &n); err != nil {
		return nil, err
	}
	out := describeNode(n.Node, n.Children)
	out["file"] = n.File
	return out, nil
}

func (t *Tools) decisionSummary(ctx context.Context, args map[string]any) (any, error) {
	if err := need(args, "file", "id"); err != nil {
		return nil, err
	}
	var hands []string
	if raw, ok := args["hands"].([]any); ok {
		for _, h := range raw {
			if s, ok := h.(string); ok && strings.TrimSpace(s) != "" {
				hands = append(hands, strings.TrimSpace(s))
			}
		}
	}
	var d decision
	q := url.Values{"file": {str(args, "file")}, "id": {str(args, "id")}, "stats": {"1"}}
	if err := t.get(ctx, "/api/decision", q, &d); err != nil {
		return nil, err
	}
	var order []string
	if len(hands) > 0 {
		var err error
		if order, err = t.order(ctx); err != nil {
			return nil, err
		}
	}
	return summarise(d, hands, order)
}

// order: the 1326 combos in solver order, asked once.
func (t *Tools) order(ctx context.Context) ([]string, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.handOrder != nil {
		return t.handOrder, nil
	}
	var r struct {
		Hands []string `json:"hands"`
	}
	if err := t.get(ctx, "/api/hand-order", nil, &r); err != nil {
		return nil, err
	}
	t.handOrder = r.Hands
	return r.Hands, nil
}

// maxInfoValue: longer tree info values are left out. A flop save's ranges
// are ~1 k characters; a turn save cut from a flop solve carries per-combo
// weights (~20 k), which Claude doesn't need (rangeCombos says the size).
const maxInfoValue = 1500

func compactInfo(info map[string]string) map[string]string {
	out := make(map[string]string, len(info))
	for k, v := range info {
		if len(v) > maxInfoValue {
			v = fmt.Sprintf("(left out: %d characters, per-combo weights)", len(v))
		}
		out[k] = v
	}
	return out
}

func nonNil(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}

func nonNilMaps(s []map[string]any) []map[string]any {
	if s == nil {
		return []map[string]any{}
	}
	return s
}

/* ------------------------------------------------------------------ solves */

type jobView struct {
	ID        string     `json:"id"`
	Name      string     `json:"name"`
	State     string     `json:"state"`
	Phase     string     `json:"phase"`
	File      string     `json:"file"`
	Board     string     `json:"board"`
	Plan      planView   `json:"plan"`
	Started   time.Time  `json:"started"`
	Ended     *time.Time `json:"ended"`
	SolveSec  float64    `json:"solveSeconds"`
	ExplChips *float64   `json:"exploitabilityChips"`
	ExplPct   *float64   `json:"exploitabilityPct"`
	EVOOP     *float64   `json:"evOOP"`
	EVIP      *float64   `json:"evIP"`
	History   []struct {
		S   float64 `json:"s"`
		Pct float64 `json:"pct"`
	} `json:"history"`
	Warnings []string `json:"warnings"`
	Error    string   `json:"error"`
	QueuePos int      `json:"queuePosition"`
}

type planView struct {
	Streets       []string       `json:"streets"`
	Pot           int            `json:"pot"`
	Stack         int            `json:"stack"`
	SPR           float64        `json:"spr"`
	OOPCombos     float64        `json:"oopCombos"`
	IPCombos      float64        `json:"ipCombos"`
	Decisions     int            `json:"decisions"`
	Terminals     int            `json:"terminals"`
	Lines         int            `json:"lines"`
	Sizes         []string       `json:"sizes"`
	Tree          map[string]any `json:"tree"`
	AccuracyPct   float64        `json:"accuracyPct"`
	AccuracyChips float64        `json:"accuracyChips"`
	MaxMinutes    int            `json:"maxMinutes"`
	BuildOnly     bool           `json:"buildOnly"`
	Rake          string         `json:"rake"`
	Warnings      []string       `json:"warnings"`
}

func (t *Tools) solvePlan(ctx context.Context, args map[string]any) (any, error) {
	var r struct {
		Name  string   `json:"name"`
		Board string   `json:"board"`
		File  string   `json:"file"`
		Plan  planView `json:"plan"`
	}
	if err := t.post(ctx, "/jobs/plan", args, &r); err != nil {
		return nil, err
	}
	return map[string]any{
		"name": r.Name, "board": r.Board, "saveAs": r.File,
		"plan": r.Plan,
		"next": "Nothing has run. pio_solve_start with the same arguments starts it.",
	}, nil
}

func (t *Tools) solveStart(ctx context.Context, args map[string]any) (any, error) {
	var j jobView
	if err := t.post(ctx, "/jobs/solve", args, &j); err != nil {
		return nil, err
	}
	return describeJob(j), nil
}

func withProp(m map[string]any, k string, v any) map[string]any {
	out := map[string]any{k: v}
	for kk, vv := range m {
		out[kk] = vv
	}
	return out
}

func (t *Tools) treeBuild(ctx context.Context, args map[string]any) (any, error) {
	spec := withProp(args, "buildOnly", true)
	var j jobView
	if err := t.post(ctx, "/jobs/solve", spec, &j); err != nil {
		return nil, err
	}
	return describeJob(j), nil
}

// batchSpecs: one spec per board of args["boards"] (or args["board"]).
func batchSpecs(args map[string]any) ([]map[string]any, error) {
	base := map[string]any{}
	for k, v := range args {
		if k != "boards" && k != "scriptName" {
			base[k] = v
		}
	}
	var boards []string
	if l, ok := args["boards"].([]any); ok {
		for _, b := range l {
			if s, ok := b.(string); ok && strings.TrimSpace(s) != "" {
				boards = append(boards, strings.TrimSpace(s))
			}
		}
	}
	if len(boards) == 0 {
		if str(args, "board") == "" {
			return nil, errors.New("give board or boards")
		}
		return []map[string]any{base}, nil
	}
	if len(boards) > 200 {
		return nil, errors.New("at most 200 boards")
	}
	name := str(args, "name")
	var out []map[string]any
	for _, b := range boards {
		s := map[string]any{}
		for k, v := range base {
			s[k] = v
		}
		s["board"], s["name"] = b, name+" "+b
		out = append(out, s)
	}
	return out, nil
}

func (t *Tools) solveQueue(ctx context.Context, args map[string]any) (any, error) {
	specs, err := batchSpecs(args)
	if err != nil {
		return nil, err
	}
	decisions := 0
	for _, s := range specs {
		var r struct {
			Plan planView `json:"plan"`
		}
		if err := t.post(ctx, "/jobs/plan", s, &r); err != nil {
			return nil, fmt.Errorf("%s: %w (nothing queued)", str(s, "name"), err)
		}
		decisions += r.Plan.Decisions
	}
	var jobs []map[string]any
	for _, s := range specs {
		var j jobView
		if err := t.post(ctx, "/jobs/solve", s, &j); err != nil {
			return map[string]any{"queued": nonNilMaps(jobs), "error": fmt.Sprintf("%s: %v (the jobs above were queued)", str(s, "name"), err)}, nil
		}
		jobs = append(jobs, map[string]any{"id": j.ID, "name": j.Name, "state": j.State, "file": j.File})
	}
	return map[string]any{"queued": nonNilMaps(jobs), "trees": len(jobs), "decisions": decisions,
		"next": "Follow with pio_job (no id lists them all) every few minutes; read each save once its job is done. pio_job_cancel takes one out."}, nil
}

func (t *Tools) solveScript(ctx context.Context, args map[string]any) (any, error) {
	specs, err := batchSpecs(args)
	if err != nil {
		return nil, err
	}
	var r map[string]any
	if err := t.post(ctx, "/jobs/script", map[string]any{"name": str(args, "scriptName"), "specs": specs}, &r); err != nil {
		return nil, err
	}
	r["next"] = "Tell the user to run this script in PioSOLVER (it builds, solves and saves each tree in turn). The saves can then be read with the other tools."
	return r, nil
}

func (t *Tools) job(ctx context.Context, args map[string]any) (any, error) {
	id := str(args, "id")
	if id == "" {
		var r struct {
			Solving bool      `json:"solving"`
			Queued  int       `json:"queued"`
			Jobs    []jobView `json:"jobs"`
		}
		if err := t.get(ctx, "/jobs", nil, &r); err != nil {
			return nil, err
		}
		var list []map[string]any
		for _, j := range r.Jobs {
			list = append(list, map[string]any{"id": j.ID, "name": j.Name, "state": j.State, "file": j.File, "started": j.Started.Format("15:04")})
		}
		return map[string]any{"solving": r.Solving, "queued": r.Queued, "jobs": nonNilMaps(list)}, nil
	}
	var j jobView
	if err := t.get(ctx, "/jobs/"+url.PathEscape(id), nil, &j); err != nil {
		return nil, err
	}
	return describeJob(j), nil
}

func (t *Tools) jobCancel(ctx context.Context, args map[string]any) (any, error) {
	if err := need(args, "id"); err != nil {
		return nil, err
	}
	var j jobView
	if err := t.post(ctx, "/jobs/"+url.PathEscape(str(args, "id"))+"/cancel", map[string]any{}, &j); err != nil {
		return nil, err
	}
	return describeJob(j), nil
}

// describeJob: the job without its full history (the last 5 readings).
func describeJob(j jobView) map[string]any {
	out := map[string]any{
		"id": j.ID, "name": j.Name, "state": j.State, "phase": j.Phase, "file": j.File, "board": j.Board,
		"solvedSeconds": j.SolveSec,
		"target":        map[string]any{"accuracyPct": j.Plan.AccuracyPct, "maxMinutes": j.Plan.MaxMinutes},
		"tree":          map[string]any{"decisions": j.Plan.Decisions, "lines": j.Plan.Lines, "sizes": j.Plan.Sizes, "streets": j.Plan.Streets},
	}
	if j.ExplPct != nil {
		out["exploitabilityPct"] = *j.ExplPct
		out["exploitabilityChips"] = *j.ExplChips
	}
	if j.EVOOP != nil && j.EVIP != nil {
		out["rootEV"] = map[string]float64{"OOP": *j.EVOOP, "IP": *j.EVIP}
	}
	if n := len(j.History); n > 0 {
		h := j.History
		if n > 5 {
			h = h[n-5:]
		}
		var pts []string
		for _, p := range h {
			pts = append(pts, fmt.Sprintf("%.0fs: %.3f%%", p.S, p.Pct))
		}
		out["progress"] = pts
	}
	if len(j.Warnings) > 0 {
		out["warnings"] = j.Warnings
	}
	if j.Error != "" {
		out["error"] = j.Error
	}
	if j.Plan.BuildOnly {
		out["buildOnly"] = true
	}
	switch j.State {
	case "queued":
		out["queuePosition"] = j.QueuePos
		out["next"] = "Waiting for the jobs before it; check again with pio_job later."
	case "running":
		out["next"] = "Check again with pio_job in 30–60 s."
	case "done":
		if j.Plan.BuildOnly {
			out["next"] = fmt.Sprintf("Built and saved unsolved as %q: open it in PioSOLVER, or solve it with pio_solve_start (same spec, without buildOnly).", j.File)
			break
		}
		out["next"] = fmt.Sprintf("Read it: pio_tree_info / pio_decision_summary with file %q, id \"r:0\".", j.File)
	}
	return out
}
