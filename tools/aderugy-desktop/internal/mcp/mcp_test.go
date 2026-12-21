package mcp

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"math"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"aderugy.fr/aderugy-desktop/internal/bridge"
)

// session runs a Server on pipes and talks to it line by line.
type session struct {
	t   *testing.T
	in  io.WriteCloser
	out *bufio.Reader
}

func startServer(t *testing.T, base string) *session {
	t.Helper()
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	s := &Server{Version: "test", Tools: NewTools(base)}
	done := make(chan error, 1)
	go func() { done <- s.Serve(context.Background(), inR, outW); outW.Close() }()
	t.Cleanup(func() {
		inW.Close()
		select {
		case err := <-done:
			if err != nil {
				t.Errorf("Serve: %v", err)
			}
		case <-time.After(5 * time.Second):
			t.Error("Serve did not return after stdin closed")
		}
	})
	return &session{t: t, in: inW, out: bufio.NewReader(outR)}
}

func (s *session) send(line string) {
	s.t.Helper()
	if _, err := io.WriteString(s.in, line+"\n"); err != nil {
		s.t.Fatal(err)
	}
}

func (s *session) recv() map[string]any {
	s.t.Helper()
	ch := make(chan string, 1)
	go func() {
		l, _ := s.out.ReadString('\n')
		ch <- l
	}()
	select {
	case l := <-ch:
		var m map[string]any
		if err := json.Unmarshal([]byte(l), &m); err != nil {
			s.t.Fatalf("not JSON: %q", l)
		}
		return m
	case <-time.After(30 * time.Second):
		s.t.Fatal("no answer")
		return nil
	}
}

func (s *session) call(id int, name string, args any) (text string, isError bool) {
	s.t.Helper()
	b, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": id, "method": "tools/call",
		"params": map[string]any{"name": name, "arguments": args}})
	s.send(string(b))
	m := s.recv()
	res, ok := m["result"].(map[string]any)
	if !ok {
		s.t.Fatalf("%s: no result: %v", name, m)
	}
	content := res["content"].([]any)[0].(map[string]any)
	return content["text"].(string), res["isError"] == true
}

// fakeBridge answers like bridge.Handler, with canned bodies.
func fakeBridge(t *testing.T, routes map[string]string) string {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, ok := routes[r.URL.Path]
		if !ok {
			w.WriteHeader(404)
			_, _ = io.WriteString(w, `{"error":"not_found","message":"no such route"}`)
			return
		}
		if strings.HasPrefix(body, "423 ") {
			w.WriteHeader(423)
			body = body[4:]
		}
		_, _ = io.WriteString(w, body)
	}))
	t.Cleanup(srv.Close)
	return srv.URL
}

func TestProtocol(t *testing.T) {
	base := fakeBridge(t, map[string]string{
		"/api/health": `{"bridge":"aderugy-desktop","version":"1.2.3","solvesDir":"D:\\Poker\\Solvers","pioPath":"x.exe","gameMode":false,
			"status":{"state":"ready","file":"a/b.cfr","board":["8h","5d","3d"],"pioVersion":"PioSOLVER-edge 3.3.0"}}`,
	})
	s := startServer(t, base)

	s.send(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"claude-ai","version":"0.1"}}}`)
	m := s.recv()
	res := m["result"].(map[string]any)
	if res["protocolVersion"] != "2025-06-18" || m["id"] != float64(1) {
		t.Fatalf("initialize: %v", m)
	}
	if _, ok := res["capabilities"].(map[string]any)["tools"]; !ok {
		t.Fatalf("no tools capability: %v", res)
	}

	// Notifications get no answer: the next line read is the ping's.
	s.send(`{"jsonrpc":"2.0","method":"notifications/initialized"}`)
	s.send(`{"jsonrpc":"2.0","id":"p","method":"ping"}`)
	if m = s.recv(); m["id"] != "p" || m["result"] == nil {
		t.Fatalf("ping: %v", m)
	}

	s.send(`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`)
	tools := s.recv()["result"].(map[string]any)["tools"].([]any)
	if len(tools) != 14 {
		t.Fatalf("%d tools", len(tools))
	}
	writes := map[string]bool{"pio_solve_start": true, "pio_job_cancel": true, "pio_tree_build": true, "pio_solve_queue": true, "pio_solve_script": true}
	for _, x := range tools {
		tool := x.(map[string]any)
		ro := tool["annotations"].(map[string]any)["readOnlyHint"] == true
		if tool["inputSchema"].(map[string]any)["type"] != "object" || ro == writes[tool["name"].(string)] {
			t.Errorf("tool %v", tool)
		}
		// Hand links open the running app, on its own port.
		d := tool["description"].(string)
		if strings.Contains(d, appURL) || (tool["name"] == "pt4_query" && !strings.Contains(d, base+"/replay/")) {
			t.Errorf("app links in %v: %s", tool["name"], d)
		}
	}
	if in := res["instructions"].(string); strings.Contains(in, appURL) || !strings.Contains(in, base+"/replay/") {
		t.Errorf("app links in the instructions: %s", in)
	}

	text, isErr := s.call(3, "pio_status", map[string]any{})
	if isErr || !strings.Contains(text, `"solverState": "ready"`) || !strings.Contains(text, "8h 5d 3d") {
		t.Fatalf("pio_status: %v %s", isErr, text)
	}

	s.send(`{"jsonrpc":"2.0","id":4,"method":"resources/list"}`)
	if e := s.recv()["error"].(map[string]any); e["code"] != float64(codeMethodNotFound) {
		t.Fatalf("unknown method: %v", e)
	}
	s.send(`{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"pio_solve","arguments":{}}}`)
	if e := s.recv()["error"].(map[string]any); e["code"] != float64(codeInvalidParams) {
		t.Fatalf("unknown tool: %v", e)
	}
	s.send(`{not json`)
	if e := s.recv()["error"].(map[string]any); e["code"] != float64(codeParse) {
		t.Fatalf("parse error: %v", e)
	}
	if text, isErr = s.call(6, "pio_node", map[string]any{"file": "a.cfr"}); !isErr || !strings.Contains(text, "id is required") {
		t.Fatalf("missing argument: %v %s", isErr, text)
	}
}

func TestGameModeAndNotRunning(t *testing.T) {
	base := fakeBridge(t, map[string]string{
		"/api/decision": `423 {"error":"game_mode","message":"Game mode is on"}`,
	})
	s := startServer(t, base)
	text, isErr := s.call(1, "pio_decision_summary", map[string]any{"file": "a.cfr", "id": "r:0"})
	if !isErr || !strings.Contains(text, "Game mode is on") || !strings.Contains(text, "Don't retry") {
		t.Fatalf("game mode: %v %s", isErr, text)
	}

	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	dead := "http://" + ln.Addr().String()
	ln.Close()
	s2 := startServer(t, dead)
	if text, isErr = s2.call(1, "pio_status", nil); !isErr || !strings.Contains(text, "isn't running") {
		t.Fatalf("not running: %v %s", isErr, text)
	}
}

func TestHandClass(t *testing.T) {
	for combo, want := range map[string]string{"AsKh": "AKo", "AhKh": "AKs", "QsQd": "QQ", "3c2c": "32s", "2dTc": "T2o"} {
		if got := handClass(combo); got != want {
			t.Errorf("handClass(%s) = %s, want %s", combo, got, want)
		}
	}
	for in, want := range map[string]string{"aks": "AKs", "KAo": "AKo", "qq": "QQ", "QQs": "", "AK": "", "A1s": "", "t9s": "T9s"} {
		if got := normaliseClass(in); got != want {
			t.Errorf("normaliseClass(%s) = %q, want %q", in, got, want)
		}
	}
}

func TestActionLabels(t *testing.T) {
	// OOP to act, nothing to call, pot 60: check / bet 45 (75 %).
	n := node{ID: "r:0", Player: "OOP", Pot: pot{0, 0, 60}}
	if got := actionLabel(n, node{Last: "c"}); got != "check" {
		t.Error(got)
	}
	if got := actionLabel(n, node{Last: "b45"}); got != "bet 45 (75% pot)" {
		t.Error(got)
	}
	// IP faces 45 into 60: call 45 / raise to 135 (+135: 90 more after calling 45, pot after call 150 → 60 %).
	n = node{ID: "r:0:b45", Player: "IP", Pot: pot{45, 0, 60}}
	if got := actionLabel(n, node{Last: "c"}); got != "call 45" {
		t.Error(got)
	}
	if got := actionLabel(n, node{Last: "b135"}); got != "raise to 135 in the hand (3x the bet, 60% of the pot after calling)" {
		t.Error(got)
	}
	// A re-raise: OOP bet 20, IP raised to 60 → no multiple (the street
	// start isn't in the node).
	n = node{ID: "r:0:b20:b60", Player: "OOP", Pot: pot{20, 60, 60}}
	if got := actionLabel(n, node{Last: "b240"}); got != "raise to 240 in the hand (+220, 100% of the pot after calling)" {
		t.Error(got)
	}
	// Turn: the flop's bet doesn't count.
	for id, want := range map[string]bool{"r:0:b45": true, "r:0:b45:b135": false, "r:0:b45:c:As:c:b100": true, "r:0:c:b72": true} {
		if got := firstRaiseOfStreet(id); got != want {
			t.Errorf("firstRaiseOfStreet(%s) = %v", id, got)
		}
	}
	if got := actionLabel(n, node{Last: "f"}); got != "fold" {
		t.Error(got)
	}
}

func TestCompactInfo(t *testing.T) {
	long := strings.Repeat("AsAh:0.5,", 300)
	got := compactInfo(map[string]string{"Range1": long, "Pot": "55"})
	if got["Pot"] != "55" || !strings.HasPrefix(got["Range1"], "(left out: 2700 characters") {
		t.Fatalf("%v", got)
	}
}

func TestSummariseMath(t *testing.T) {
	nan := math.NaN()
	d := decision{
		File: "x.cfr", Player: "OOP",
		Node:     node{ID: "r:0", Player: "OOP", Board: []string{"8h", "5d", "3d"}, Pot: pot{0, 0, 60}, Solved: true},
		Children: []node{{ID: "r:0:b45", Last: "b45"}, {ID: "r:0:c", Last: "c"}},
		// 4 combos: AsAh (in range, always bets), KsKh (half), QsQh (out of range), JsJh (weight 0.5, checks).
		Range:    vec{1, 1, 0, 0.5},
		Strategy: []vec{{1, 0.5, 0, 0}, {0, 0.5, 0, 1}},
	}
	d.Stats = &decisionStats{
		Equity: vec{0.9, 0.8, nan, 0.5}, EquityWeights: vec{1, 1, 0, 0.5}, EquityTotal: 0.78,
		EV: vec{100, 50, nan, 20}, EVWeights: vec{1, 1, 0, 0.5},
		ChildEV: []vec{{100, 40, nan, 0}, {90, 60, nan, 20}},
	}
	order := []string{"AsAh", "KsKh", "QsQh", "JsJh"}
	out, err := summarise(d, []string{"KK", "QQ", "xx"}, order)
	if err != nil {
		t.Fatal(err)
	}
	acts := out["actions"].([]map[string]any)
	// bet: 1 + 0.5 = 1.5 of 2.5 combos = 60 %; check 40 %.
	if acts[0]["frequencyPct"] != 60.0 || acts[1]["frequencyPct"] != 40.0 || acts[0]["combos"] != 1.5 {
		t.Fatalf("frequencies %v", acts)
	}
	if acts[0]["action"] != "bet 45 (75% pot)" || acts[1]["action"] != "check" {
		t.Errorf("labels %v", acts)
	}
	// bet EV: (100·1·1 + 40·1·0.5) / 1.5 = 80; check EV: (60·0.5 + 20·0.5·1) / 1 = 40.
	if acts[0]["ev"] != 80.0 || acts[1]["ev"] != 40.0 {
		t.Errorf("action EVs %v", acts)
	}
	rng := out["range"].(map[string]any)
	// range EV: (100 + 50 + 20·0.5) / 2.5 = 64; 64/60 = 106.7 % pot.
	if rng["ev"] != 64.0 || rng["evPctPot"] != 106.7 || rng["equityPct"] != 78.0 {
		t.Errorf("range %v", rng)
	}
	hands := out["hands"].([]map[string]any)
	kk := hands[0]
	if kk["hand"] != "KK" || kk["actionPct"].(map[string]float64)["check"] != 50 || kk["equityPct"] != 80.0 {
		t.Errorf("KK %v", kk)
	}
	if hands[1]["combosInRange"] != 0.0 || hands[1]["note"] == nil {
		t.Errorf("QQ %v", hands[1])
	}
	if hands[2]["error"] == nil {
		t.Errorf("xx %v", hands[2])
	}
	if _, err := json.Marshal(out); err != nil {
		t.Fatal(err)
	}
}

// The real chain: MCP server → bridge.Handler → bridge.Manager → the replay
// fake of PioSOLVER (testdata/replay_pio.py, the recorded 8h5d3d.cfr session).
func TestAgainstBridge(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the replay fake is a Python script")
	}
	if _, err := exec.LookPath("python3"); err != nil {
		t.Skip("python3 needed for the replay fake")
	}
	const saveRel = "BB vs BTN/Second souffle/8h5d3d.cfr"
	replay, _ := filepath.Abs("../../testdata/replay_pio.py")
	root := t.TempDir()
	save := filepath.Join(root, filepath.FromSlash(saveRel))
	if err := os.MkdirAll(filepath.Dir(save), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(save, []byte("the replay fake ignores it"), 0o644); err != nil {
		t.Fatal(err)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	cfg := bridge.DefaultConfig()
	cfg.PioPath, cfg.SolvesDir, cfg.Port, cfg.PT4 = replay, root, port, ""
	app := bridge.NewApp(cfg, filepath.Join(t.TempDir(), "config.json"), "test")
	srv := &http.Server{Handler: app.Handler()}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close(); app.Shutdown() })

	s := startServer(t, "http://127.0.0.1:"+strconv.Itoa(port))

	text, isErr := s.call(1, "pio_list_files", map[string]any{"dir": "BB vs BTN/Second souffle"})
	if isErr || !strings.Contains(text, saveRel) {
		t.Fatalf("list: %v %s", isErr, text)
	}
	text, isErr = s.call(2, "pio_tree_info", map[string]any{"file": saveRel})
	if isErr || !strings.Contains(text, `"board": "8h 5d 3d"`) || !strings.Contains(text, `"firstDecision"`) {
		t.Fatalf("tree: %v %s", isErr, text)
	}
	text, isErr = s.call(3, "pio_node", map[string]any{"file": saveRel, "id": "r:0"})
	if isErr || !strings.Contains(text, `"toAct": "OOP"`) || !strings.Contains(text, "check") {
		t.Fatalf("node: %v %s", isErr, text)
	}

	text, isErr = s.call(4, "pio_decision_summary", map[string]any{"file": saveRel, "id": "r:0", "hands": []string{"88", "76s"}})
	if isErr {
		t.Fatalf("summary: %s", text)
	}
	if len(text) > 6000 {
		t.Errorf("summary is %d characters: it should stay small", len(text))
	}
	var sum struct {
		Actions []struct {
			Action string  `json:"action"`
			Freq   float64 `json:"frequencyPct"`
			EV     *float64
		} `json:"actions"`
		Range struct {
			Equity float64 `json:"equityPct"`
			EV     float64 `json:"ev"`
		} `json:"range"`
		Hands []struct {
			Hand   string  `json:"hand"`
			Equity float64 `json:"equityPct"`
		} `json:"hands"`
	}
	if err := json.Unmarshal([]byte(text), &sum); err != nil {
		t.Fatal(err)
	}
	total := 0.0
	for _, a := range sum.Actions {
		total += a.Freq
	}
	if len(sum.Actions) < 2 || math.Abs(total-100) > 0.5 {
		t.Errorf("frequencies add up to %.1f: %s", total, text)
	}
	if sum.Range.Equity <= 0 || sum.Range.Equity >= 100 || sum.Range.EV <= 0 {
		t.Errorf("range %+v", sum.Range)
	}
	// Phase 0: 8s8c (a set) has 92.5 % equity at the root.
	if len(sum.Hands) != 2 || sum.Hands[0].Hand != "88" || sum.Hands[0].Equity < 85 {
		t.Errorf("hands %+v", sum.Hands)
	}
	t.Logf("pio_decision_summary r:0 (%d chars):\n%s", len(text), text)

	// Game mode: the same call is refused, with words Claude can relay.
	if err := app.SetGameMode(true); err != nil {
		t.Fatal(err)
	}
	if text, isErr = s.call(5, "pio_decision_summary", map[string]any{"file": saveRel, "id": "r:0"}); !isErr || !strings.Contains(text, "Game mode is on") {
		t.Fatalf("game mode: %v %s", isErr, text)
	}
	if text, isErr = s.call(6, "pio_status", nil); isErr || !strings.Contains(text, `"gameMode": true`) {
		t.Fatalf("status in game mode: %v %s", isErr, text)
	}
}

// Solving through the MCP: plan, start, follow — real bridge, fake solver.
func TestSolveThroughMCP(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the fake solver is a Python script")
	}
	if _, err := exec.LookPath("python3"); err != nil {
		t.Skip("python3 needed")
	}
	old := bridge.SliceSeconds
	bridge.SliceSeconds = 1
	t.Cleanup(func() { bridge.SliceSeconds = old })
	fake, _ := filepath.Abs("../../testdata/fake_pio_solve.py")
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	cfg := bridge.DefaultConfig()
	cfg.PioPath, cfg.SolvesDir, cfg.Port, cfg.PT4 = fake, t.TempDir(), ln.Addr().(*net.TCPAddr).Port, ""
	app := bridge.NewApp(cfg, filepath.Join(t.TempDir(), "config.json"), "test")
	srv := &http.Server{Handler: app.Handler()}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close(); app.Shutdown() })
	s := startServer(t, "http://"+ln.Addr().String())

	args := map[string]any{"name": "As7s2h4c x-x", "board": "As7s2h4c", "pot": 88, "stack": 960, "maxMinutes": 1,
		"oopRange": "77,66,A9s,K9s,QJo,JTo,T9o,98s:0.75,65s,54s", "ipRange": "AA,KK,QQ,AKs,AQs,KQs,QJs,JTs,AKo"}
	text, isErr := s.call(1, "pio_solve_plan", args)
	if isErr || !strings.Contains(text, `"saveAs": "Claude/As7s2h4c x-x.cfr"`) || !strings.Contains(text, `"decisions"`) {
		t.Fatalf("plan: %v %s", isErr, text)
	}
	text, isErr = s.call(2, "pio_solve_start", args)
	if isErr || !strings.Contains(text, `"state": "running"`) {
		t.Fatalf("start: %v %s", isErr, text)
	}
	var j map[string]any
	for i := 0; i < 300; i++ {
		text, isErr = s.call(3+i, "pio_job", map[string]any{"id": "1"})
		if isErr {
			t.Fatal(text)
		}
		_ = json.Unmarshal([]byte(text), &j)
		if j["state"] != "running" {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if j["state"] != "done" || j["warnings"] != nil || !strings.Contains(j["next"].(string), "Claude/As7s2h4c x-x.cfr") {
		t.Fatalf("job: %s", text)
	}
	t.Logf("pio_job when done:\n%s", text)
	if text, isErr = s.call(500, "pio_job", nil); isErr || !strings.Contains(text, `"state": "done"`) {
		t.Fatalf("list: %s", text)
	}
	bad := map[string]any{"name": "x", "board": "As7s", "oopRange": "AA", "ipRange": "KK", "pot": 88, "stack": 960}
	if text, isErr = s.call(501, "pio_solve_plan", bad); !isErr || !strings.Contains(text, "board") {
		t.Fatalf("bad spec: %v %s", isErr, text)
	}
}
