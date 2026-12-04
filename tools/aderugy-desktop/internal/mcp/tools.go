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
	Base   string // http://127.0.0.1:7878
	Client *http.Client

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
)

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
}

func (t *Tools) List() []toolDef {
	out := make([]toolDef, len(defs))
	for i, d := range defs {
		d.Annotations = readOnly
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
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return err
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
	body, err := io.ReadAll(io.LimitReader(res.Body, 64<<20))
	if err != nil {
		return err
	}
	if res.StatusCode != http.StatusOK {
		var e struct{ Error, Message string }
		_ = json.Unmarshal(body, &e)
		if e.Error == "" {
			e.Error, e.Message = "http_error", strings.TrimSpace(string(body))
		}
		return &BridgeError{Status: res.StatusCode, Code: e.Error, Message: e.Message}
	}
	return json.Unmarshal(body, out)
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
