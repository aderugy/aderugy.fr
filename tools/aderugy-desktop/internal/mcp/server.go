// Package mcp is aderugy-desktop's MCP server: `aderugy-desktop.exe --mcp`,
// started by Claude Desktop (or Claude Code) over stdio.
//
// It is a thin relay: it never touches PioSOLVER itself. Every tool call
// becomes a GET on the aderugy-desktop already running on 127.0.0.1 (the one
// process that owns the solver and its queue), and the answer is summarised
// before Claude sees it: never a raw 1326-value vector.
//
// For now it only reads (testing the interface Claude → MCP → bridge → Pio):
// building, solving and node-locking come later. Game mode applies here too:
// the bridge refuses every solver request and the tools say so.
//
// The protocol part is a small JSON-RPC 2.0 loop over newline-delimited
// stdio (initialize, ping, tools/list, tools/call), like pt4/pgwire.go: no
// dependency to download, nothing to keep tidy in go.sum.
package mcp

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"

	"aderugy.fr/aderugy-desktop/internal/jsonsafe"
)

// ProtocolVersions this server speaks, newest first. A client asking for one
// of them gets it back; any other gets the first.
var ProtocolVersions = []string{"2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"}

const instructions = `Interface to the user's PioSOLVER and PokerTracker 4 database, through the aderugy-desktop app running on their Windows PC: read saves, and run new solves.

- Start with pio_status (if it reports mcpOutdated, tell the user to restart Claude Desktop before solving), then pio_list_files to find saves (.cfr). A file is a path relative to the solves folder, with forward slashes, e.g. "BB vs BTN/Second souffle/8h5d3d.cfr".
- Node ids are PioSOLVER's: "r" is the root, "r:0" the first decision, then one token per step: c (check/call), f (fold), bNNN (bet or raise; NNN = chips that player has put in during the WHOLE hand), or a card (e.g. "As") where one is dealt. Example: r:0:c:b45.
- Amounts are in chips, as the solver gives them; pot = oop + ip + start.
- pio_decision_summary gives the strategy of a decision summarised: frequency and EV of each action over the range, range equity and EV, and per-hand detail on request. Use it rather than asking for raw data.
- Solving: pio_solve_plan first (nothing runs; show the user the tree size and the sizes), then pio_solve_start, then follow with pio_job every 30–60 s. The solve is saved as Claude/<name>.cfr; read it with the other tools once the job is done. While a job runs, reads answer that the solver is busy. Pot and stack are in chips, ranges in PioSOLVER syntax, bet sizes in % of the pot, raises as multiples of the bet faced.
- Working on your own: jobs queue up and run one after the other, unattended. pio_solve_queue plans then queues a whole set (e.g. a flop subset: same ranges and tree, one board each); pio_tree_build builds and saves a tree without solving it; pio_solve_script writes a PioSOLVER script the user runs themselves. For a study task (e.g. "how does the c-bet strategy change across flops"), plan one tree, tell the user the size and the total time you expect, queue the set, then read each save as its job finishes (pio_job without id) and compare with pio_decision_summary. Reads are refused while a job runs, so analyse between jobs or once the queue is empty.
- Sizings: always work at NL1000 sizings, i.e. 1 bb = 10 chips (100 bb effective preflop = 1000 chips; BTN open 2.5bb vs BB call = pot 55, stack 975). Convert every amount the user gives in bb, and read existing saves in the same scale.
- Accuracy: unless the user says otherwise, accuracyPct 0.25 (% of the pot) in a single-raised pot and 0.1 in a 3bet pot (and 4bet pots).
- Rake: a tree has rake only when rakePct and rakeCap are given (set_rake on the final pot). If the user did not say whether to use rake, ask them before planning whether to apply the NL100 default rake: 5.5 % capped at 40 chips (4 bb).
- If a tool answers that game mode is on, PioSOLVER is off on purpose while the user plays: do not retry; tell them.
- PokerTracker 4 (the user's hand database, ~400k cash hands on Winamax and Betclic, accounts aderugx and aderugy): pt4_query runs one read-only SELECT (its description has the schema), pt4_hand reads one hand. When you show hands, give each one's replayer link, {app}/replay/<id_hand> (opens it in the app), and a one-line summary (date, stake, position, cards, result in bb); for several hands, add one link that opens the whole list, {app}/replay/<id>,<id>,<id> (at most 500). Game mode doesn't block these.`

// Server answers MCP requests with the tools in tools.go.
type Server struct {
	Version string
	Tools   *Tools
	Logf    func(format string, args ...any)

	wmu sync.Mutex
	out io.Writer
}

type request struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type response struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

const (
	codeParse          = -32700
	codeInvalidRequest = -32600
	codeMethodNotFound = -32601
	codeInvalidParams  = -32602
)

// Serve reads requests from in until EOF (the client closed stdin) or ctx
// ends, and writes the answers to out. Requests run concurrently (a slow
// solver call doesn't hold back a ping); answers are written whole, one per line.
func (s *Server) Serve(ctx context.Context, in io.Reader, out io.Writer) error {
	s.out = out
	if s.Logf == nil {
		s.Logf = func(string, ...any) {}
	}
	r := bufio.NewReaderSize(in, 1<<20)
	var wg sync.WaitGroup
	defer wg.Wait()
	lines := make(chan []byte)
	errc := make(chan error, 1)
	go func() {
		for {
			line, err := r.ReadBytes('\n')
			if len(bytes.TrimSpace(line)) > 0 {
				lines <- line
			}
			if err != nil {
				errc <- err
				return
			}
		}
	}()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case err := <-errc:
			if errors.Is(err, io.EOF) {
				return nil
			}
			return err
		case line := <-lines:
			wg.Add(1)
			go func() {
				defer wg.Done()
				s.handleLine(ctx, line)
			}()
		}
	}
}

func (s *Server) handleLine(ctx context.Context, line []byte) {
	line = bytes.TrimSpace(line)
	if len(line) > 0 && line[0] == '[' {
		s.write(response{JSONRPC: "2.0", ID: json.RawMessage("null"),
			Error: &rpcError{codeInvalidRequest, "batches are not supported"}})
		return
	}
	var req request
	if err := json.Unmarshal(line, &req); err != nil {
		s.write(response{JSONRPC: "2.0", ID: json.RawMessage("null"), Error: &rpcError{codeParse, "parse error: " + err.Error()}})
		return
	}
	if len(req.ID) == 0 || string(req.ID) == "null" {
		// A notification (initialized, cancelled, …) or a response to a
		// request we never send: nothing to answer.
		return
	}
	result, rerr := s.dispatch(ctx, req)
	resp := response{JSONRPC: "2.0", ID: req.ID}
	if rerr != nil {
		resp.Error = rerr
	} else {
		resp.Result = result
	}
	s.write(resp)
}

func (s *Server) dispatch(ctx context.Context, req request) (any, *rpcError) {
	switch req.Method {
	case "initialize":
		var p struct {
			ProtocolVersion string `json:"protocolVersion"`
			ClientInfo      struct {
				Name    string `json:"name"`
				Version string `json:"version"`
			} `json:"clientInfo"`
		}
		_ = json.Unmarshal(req.Params, &p)
		version := ProtocolVersions[0]
		for _, v := range ProtocolVersions {
			if v == p.ProtocolVersion {
				version = v
			}
		}
		s.Logf("initialize: %s %s, protocol %s → %s", p.ClientInfo.Name, p.ClientInfo.Version, p.ProtocolVersion, version)
		return map[string]any{
			"protocolVersion": version,
			"capabilities":    map[string]any{"tools": map[string]any{"listChanged": false}},
			"serverInfo": map[string]any{
				"name":    "aderugy-desktop",
				"title":   "aderugy-desktop (PioSOLVER)",
				"version": s.Version,
			},
			"instructions": strings.ReplaceAll(instructions, appURL, s.Tools.Base),
		}, nil
	case "ping":
		return map[string]any{}, nil
	case "tools/list":
		return map[string]any{"tools": s.Tools.List()}, nil
	case "tools/call":
		var p struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &p); err != nil || p.Name == "" {
			return nil, &rpcError{codeInvalidParams, "tools/call needs a tool name"}
		}
		if !s.Tools.Has(p.Name) {
			return nil, &rpcError{codeInvalidParams, "unknown tool: " + p.Name}
		}
		s.Logf("call %s %s", p.Name, string(p.Arguments))
		data, err := s.Tools.Call(ctx, p.Name, p.Arguments)
		if err != nil {
			s.Logf("call %s: %v", p.Name, err)
			return toolResult(err.Error(), true), nil
		}
		text, _ := json.MarshalIndent(data, "", " ")
		return toolResult(string(text), false), nil
	default:
		return nil, &rpcError{codeMethodNotFound, "method not found: " + req.Method}
	}
}

func toolResult(text string, isError bool) map[string]any {
	return map[string]any{
		"content": []map[string]string{{"type": "text", "text": text}},
		"isError": isError,
	}
}

func (s *Server) write(r response) {
	b, err := jsonsafe.Marshal(r)
	if err != nil {
		b, _ = json.Marshal(response{JSONRPC: "2.0", ID: r.ID, Error: &rpcError{-32603, fmt.Sprint("encoding the answer: ", err)}})
	}
	s.wmu.Lock()
	defer s.wmu.Unlock()
	_, _ = s.out.Write(append(b, '\n'))
}
