package bridge

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

const testOOP = "77,66,55,44,33,22,ATo,A9s,A9o,A8s,A8o,K9s,QJo,JTo,T9o,98s:0.75,87s:0.75,76s:0.75,65s,54s,43s"
const testIP = "AA,KK,QQ,JJ,TT,99,88,AKs,AQs,AJs,ATs,A5s,KQs,KJs,QJs,JTs,T9s,98s,87s,AKo,AQo,AJo,KQo"

func newSolveApp(t *testing.T, env ...string) *App {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the fake solver is a Python script")
	}
	if _, err := exec.LookPath("python3"); err != nil {
		t.Skip("python3 needed for the fake solver")
	}
	for i := 0; i+1 < len(env); i += 2 {
		t.Setenv(env[i], env[i+1])
	}
	old := SliceSeconds
	SliceSeconds = 1
	t.Cleanup(func() { SliceSeconds = old })
	fake, _ := filepath.Abs("../../testdata/fake_pio_solve.py")
	cfg := DefaultConfig()
	cfg.PioPath, cfg.SolvesDir, cfg.PT4 = fake, t.TempDir(), ""
	a := NewApp(cfg, filepath.Join(t.TempDir(), "config.json"), "test")
	t.Cleanup(a.Shutdown)
	return a
}

func post(t *testing.T, a *App, path, body string, hdr ...string) (int, map[string]any) {
	t.Helper()
	req := httptest.NewRequest("POST", path, strings.NewReader(body))
	req.Host = "127.0.0.1:7878"
	req.Header.Set("Content-Type", "application/json")
	for i := 0; i+1 < len(hdr); i += 2 {
		req.Header.Set(hdr[i], hdr[i+1])
	}
	rec := httptest.NewRecorder()
	a.Handler().ServeHTTP(rec, req)
	var out map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

func spec(name string) string {
	b, _ := json.Marshal(map[string]any{"name": name, "board": "As7s2h4c", "oopRange": testOOP, "ipRange": testIP,
		"pot": 88, "stack": 960, "accuracyPct": 0.3, "maxMinutes": 1})
	return string(b)
}

func waitJob(t *testing.T, a *App, id string) map[string]any {
	t.Helper()
	deadline := time.Now().Add(60 * time.Second)
	for time.Now().Before(deadline) {
		_, j := get(t, a, "/jobs/"+id)
		if j["state"] != "running" && j["state"] != "queued" {
			return j
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatal("job still running")
	return nil
}

func TestSolveJob(t *testing.T) {
	a := newSolveApp(t)

	code, plan := post(t, a, "/jobs/plan", spec("As7s2h4c test"))
	if code != 200 || plan["file"] != "Claude/As7s2h4c test.cfr" {
		t.Fatalf("plan: %d %v", code, plan)
	}
	if p := plan["plan"].(map[string]any); p["decisions"].(float64) < 50 || p["accuracyChips"].(float64) != 0.264 {
		t.Fatalf("plan %v", p)
	}
	if code, body := post(t, a, "/jobs/plan", `{"name":"x","board":"AsAs","oopRange":"AA","ipRange":"KK","pot":1,"stack":1}`); code != 422 {
		t.Fatalf("bad spec: %d %v", code, body)
	}
	// A browser can't start one.
	if code, _ := post(t, a, "/jobs/solve", spec("x"), "Origin", "https://aderugy.fr"); code != 403 {
		t.Fatalf("from a site: %d", code)
	}

	code, job := post(t, a, "/jobs/solve", spec("As7s2h4c test"))
	if code != http.StatusAccepted || job["id"] != "1" {
		t.Fatalf("start: %d %v", code, job)
	}
	j := waitJob(t, a, "1")
	if j["state"] != "done" || j["error"] != nil {
		t.Fatalf("job %v", j)
	}
	if w := j["warnings"].([]any); len(w) != 0 {
		t.Fatalf("warnings (the built tree should match the plan): %v", w)
	}
	// 2.0 halved at each reading: 1, 0.5, 0.25 ≤ 0.264 → three slices.
	if h := j["history"].([]any); len(h) != 3 || j["exploitabilityChips"] != 0.25 {
		t.Fatalf("history %v, expl %v", h, j["exploitabilityChips"])
	}
	save := filepath.Join(a.Config().SolvesDir, "Claude", "As7s2h4c test.cfr")
	if _, err := os.Stat(save); err != nil {
		t.Fatal("not saved")
	}
	if st := a.Manager().Status(); st.File != "Claude/As7s2h4c test.cfr" || strings.Join(st.Board, "") != "As7s2h4c" {
		t.Errorf("status after the job: %+v", st)
	}
	// Same name again: a new file.
	_, job = post(t, a, "/jobs/solve", spec("As7s2h4c test"))
	if job["file"] != "Claude/As7s2h4c test (2).cfr" {
		t.Errorf("second file %v", job["file"])
	}
	waitJob(t, a, job["id"].(string))
	_, list := get(t, a, "/jobs")
	if jobs := list["jobs"].([]any); len(jobs) != 2 || jobs[0].(map[string]any)["id"] != "2" {
		t.Errorf("list %v", list)
	}
}

func TestSolveJobBusyCancelGameMode(t *testing.T) {
	a := newSolveApp(t, "FAKE_WAIT", "2", "FAKE_EXPL", "1000")
	_, job := post(t, a, "/jobs/solve", spec("slow"))
	id := job["id"].(string)
	// Wait for the solving phase.
	for i := 0; i < 100; i++ {
		_, j := get(t, a, "/jobs/"+id)
		if j["phase"] == "solving" {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if rec, body := get(t, a, "/api/hand-order"); rec.Code != http.StatusConflict || body["error"] != "solving" {
		t.Fatalf("read while solving: %d %v", rec.Code, body)
	}
	// A second job waits its turn; cancelling it takes it out of the queue.
	code, other := post(t, a, "/jobs/solve", spec("other"))
	if code != http.StatusAccepted || other["state"] != "queued" || other["queuePosition"] != 1.0 {
		t.Fatalf("second job while solving: %d %v", code, other)
	}
	if code, j := post(t, a, "/jobs/"+other["id"].(string)+"/cancel", ""); code != 200 || j["state"] != "cancelled" {
		t.Fatalf("cancel queued: %d %v", code, j)
	}
	if code, _ := post(t, a, "/jobs/"+id+"/cancel", ""); code != 200 {
		t.Fatal(code)
	}
	j := waitJob(t, a, id)
	if j["state"] != "cancelled" {
		t.Fatalf("cancel: %v", j)
	}
	if _, err := os.Stat(filepath.Join(a.Config().SolvesDir, "Claude", "slow.cfr")); err == nil {
		t.Error("a cancelled job saved its tree")
	}
	// Reads work again.
	if rec, _ := get(t, a, "/api/hand-order"); rec.Code != 200 {
		t.Fatalf("after cancel: %d", rec.Code)
	}

	// Game mode stops a running job, and refuses new ones.
	_, job = post(t, a, "/jobs/solve", spec("slow 2"))
	id = job["id"].(string)
	for i := 0; i < 100; i++ {
		if _, j := get(t, a, "/jobs/"+id); j["phase"] == "solving" {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if err := a.SetGameMode(true); err != nil {
		t.Fatal(err)
	}
	if j := waitJob(t, a, id); j["state"] != "cancelled" || !strings.Contains(j["error"].(string), "Game mode") {
		t.Fatalf("game mode during a job: %v", j)
	}
	if code, body := post(t, a, "/jobs/solve", spec("x")); code != http.StatusLocked {
		t.Fatalf("start in game mode: %d %v", code, body)
	}
}

func TestParseResults(t *testing.T) {
	r := parseResults([]string{"EV OOP: 41.5", "EV IP: 46.5", "OOP's MES: 42", "IP's MES: 47", "Exploitable for: 0.264"})
	if *r.evOOP != 41.5 || *r.evIP != 46.5 || *r.expl != 0.264 {
		t.Fatalf("%v %v %v", *r.evOOP, *r.evIP, *r.expl)
	}
	if w := compareLines([]string{"r", "r:0"}, []string{"r", "r:0", "r:0:x"}); !strings.Contains(w, "extra [r:0:x]") {
		t.Fatal(w)
	}
}

func specWith(name, board string, extra map[string]any) string {
	m := map[string]any{"name": name, "board": board, "oopRange": testOOP, "ipRange": testIP,
		"pot": 88, "stack": 960, "accuracyPct": 0.3, "maxMinutes": 1}
	for k, v := range extra {
		m[k] = v
	}
	b, _ := json.Marshal(m)
	return string(b)
}

func TestQueueAndBuildOnly(t *testing.T) {
	a := newSolveApp(t, "FAKE_WAIT", "0.3")
	_, j1 := post(t, a, "/jobs/solve", specWith("q1", "As7s2h4c", nil))
	_, j2 := post(t, a, "/jobs/solve", specWith("q2", "Kd8h3c2s", map[string]any{"buildOnly": true, "rakePct": 5.5, "rakeCap": 40}))
	_, j3 := post(t, a, "/jobs/solve", specWith("q1", "As7s2h4c", nil)) // same name, still queued: another file
	if j2["state"] != "queued" || j3["file"] != "Claude/q1 (2).cfr" {
		t.Fatalf("queued %v / %v", j2, j3)
	}
	var ends []time.Time
	for _, j := range []map[string]any{j1, j2, j3} {
		v := waitJob(t, a, j["id"].(string))
		if v["state"] != "done" {
			t.Fatalf("job %v", v)
		}
		e, _ := time.Parse(time.RFC3339Nano, v["ended"].(string))
		ends = append(ends, e)
		if j["id"] == j2["id"] {
			if h := v["history"].([]any); len(h) != 0 || v["phase"] != "ended" {
				t.Fatalf("build only solved: %v", v)
			}
			// The rake is set on the built tree (PioSOLVER refuses it before build_tree).
			b, _ := os.ReadFile(filepath.Join(a.Config().SolvesDir, filepath.FromSlash(v["file"].(string))))
			if !strings.Contains(string(b), "rake 0.055 40") {
				t.Fatalf("rake not set: %q", b)
			}
		}
		if _, err := os.Stat(filepath.Join(a.Config().SolvesDir, filepath.FromSlash(v["file"].(string)))); err != nil {
			t.Fatalf("not saved: %v", v["file"])
		}
	}
	if !ends[0].Before(ends[1]) || !ends[1].Before(ends[2]) {
		t.Fatalf("not in order: %v", ends)
	}
}

func TestScript(t *testing.T) {
	a := newSolveApp(t)
	body := `{"name":"flops","specs":[` + specWith("f", "As7s2h", map[string]any{"rakePct": 5.5, "rakeCap": 40}) + "," +
		specWith("f", "Kd8h3c", map[string]any{"buildOnly": true}) + `]}`
	code, r := post(t, a, "/jobs/script", body)
	if code != 200 || r["file"] != "Claude/scripts/flops.txt" || r["trees"] != 2.0 {
		t.Fatalf("script: %d %v", code, r)
	}
	b, err := os.ReadFile(filepath.Join(a.Config().SolvesDir, "Claude", "scripts", "flops.txt"))
	if err != nil {
		t.Fatal(err)
	}
	s := string(b)
	for _, want := range []string{"build_tree\r\nset_rake 0.055 40", "build_tree\r\nset_rake 0 0", "set_board As7s2h", "set_board Kd8h3c", "set_accuracy 0.264"} {
		if !strings.Contains(s, want) {
			t.Errorf("script lacks %q", want)
		}
	}
	if strings.Count(s, "build_tree") != 2 || strings.Count(s, "\ngo\r") != 1 || strings.Count(s, "dump_tree") != 2 ||
		!strings.Contains(s, "f (2).cfr") {
		t.Errorf("script:\n%.2000s", s)
	}
	if saves := r["saves"].([]any); saves[1].(map[string]any)["saveAs"] != "Claude/f (2).cfr" {
		t.Errorf("saves %v", saves)
	}
	if code, _ := post(t, a, "/jobs/script", `{"name":"../x","specs":[`+specWith("f", "As7s2h", nil)+`]}`); code != 422 {
		t.Errorf("bad name: %d", code)
	}
	// Nothing ran: no save.
	if _, err := os.Stat(filepath.Join(a.Config().SolvesDir, "Claude", "f.cfr")); err == nil {
		t.Error("a script ran")
	}
}
