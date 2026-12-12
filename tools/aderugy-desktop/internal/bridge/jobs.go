package bridge

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"aderugy.fr/aderugy-desktop/internal/solve"
	"aderugy.fr/aderugy-desktop/internal/upi"
)

// Solve jobs: the bridge builds a tree from a solve.Spec, solves it in
// slices (reporting the exploitability after each) until the accuracy or the
// time limit, and saves it under <solves folder>/Claude/. A spec with
// buildOnly is built and saved without solving. Jobs queue up and run one at
// a time, in order; while one runs every read answers 409 "solving". Game
// mode refuses new jobs and stops the running one (the queued ones end
// cancelled when their turn comes). Only local programs (the MCP server) may
// start one.
//
//	POST /jobs/plan          spec → the plan (tree size, combos), nothing run
//	POST /jobs/solve         spec → 202 the job (queued, or running at once)
//	POST /jobs/script        {name, specs} → a PioSOLVER script file, nothing run
//	GET  /jobs               the last jobs, newest first
//	GET  /jobs/{id}          one job
//	POST /jobs/{id}/cancel   stop it (the solver is killed; nothing saved), or
//	                         take it out of the queue

// JobsFolder is where solves made through the bridge are saved.
const JobsFolder = "Claude"

// SliceSeconds: the solver runs this long between two progress readings.
var SliceSeconds = 15

type JobPoint struct {
	Seconds float64 `json:"s"`
	Pct     float64 `json:"pct"`
}

// Job is a solve job; JobView is what the API shows of it.
type Job struct {
	mu        sync.Mutex
	v         JobView
	cancelled bool
}

type JobView struct {
	ID        string     `json:"id"`
	Name      string     `json:"name"`
	State     string     `json:"state"` // queued · running · done · failed · cancelled
	Phase     string     `json:"phase"` // queued · building · solving · saving · ended
	File      string     `json:"file"`  // relative to the solves folder
	Board     string     `json:"board"`
	Plan      PlanInfo   `json:"plan"`
	Started   time.Time  `json:"started"`
	Ended     *time.Time `json:"ended,omitempty"`
	SolveSec  float64    `json:"solveSeconds"`
	ExplChips *float64   `json:"exploitabilityChips,omitempty"`
	ExplPct   *float64   `json:"exploitabilityPct,omitempty"`
	EVOOP     *float64   `json:"evOOP,omitempty"`
	EVIP      *float64   `json:"evIP,omitempty"`
	History   []JobPoint `json:"history"`
	Warnings  []string   `json:"warnings"`
	Error     string     `json:"error,omitempty"`
}

// PlanInfo is what a plan says about the solve, for the job and /jobs/plan.
type PlanInfo struct {
	Streets       []string   `json:"streets"`
	Pot           int        `json:"pot"`
	Stack         int        `json:"stack"`
	SPR           float64    `json:"spr"`
	OOPCombos     float64    `json:"oopCombos"`
	IPCombos      float64    `json:"ipCombos"`
	Decisions     int        `json:"decisions"`
	Terminals     int        `json:"terminals"`
	Lines         int        `json:"lines"`
	BetSizes      []string   `json:"sizes"`
	Tree          solve.Tree `json:"tree"`
	AccuracyPct   float64    `json:"accuracyPct"`
	AccuracyChips float64    `json:"accuracyChips"`
	MaxMinutes    int        `json:"maxMinutes"`
	Rake          string     `json:"rake"`
	BuildOnly     bool       `json:"buildOnly,omitempty"`
	Warnings      []string   `json:"warnings"`
}

func planInfo(p *solve.Plan) PlanInfo {
	w := p.Warnings
	if w == nil {
		w = []string{}
	}
	return PlanInfo{Streets: p.Streets, Pot: p.Spec.Pot, Stack: p.Spec.Stack, SPR: p.SPR,
		OOPCombos: p.OOPCombos, IPCombos: p.IPCombos, Decisions: p.Decisions, Terminals: p.Terminals,
		Lines: len(p.Lines), BetSizes: p.BetSizes, Tree: p.Tree, AccuracyPct: p.Spec.Accuracy,
		AccuracyChips: p.AccChips, MaxMinutes: p.Spec.MaxMin, Rake: p.Spec.RakeText(), BuildOnly: p.Spec.BuildOnly, Warnings: w}
}

func (j *Job) update(f func(v *JobView)) {
	j.mu.Lock()
	f(&j.v)
	j.mu.Unlock()
}

func (j *Job) snapshot() JobView {
	j.mu.Lock()
	defer j.mu.Unlock()
	c := j.v
	c.History = append([]JobPoint{}, j.v.History...)
	c.Warnings = append([]string{}, j.v.Warnings...)
	return c
}

// jobWork is a job waiting for its turn, with what it needs to run.
type jobWork struct {
	j   *Job
	p   *solve.Plan
	abs string
}

type jobStore struct {
	mu       sync.Mutex
	list     []*Job // oldest first: every queued or running job, and the last ended ones
	seq      int
	queue    []jobWork
	draining bool       // a goroutine runs the queue
	startMu  sync.Mutex // one job start at a time (the save name is reserved there)
}

// keepEnded: how many ended jobs the list keeps.
const keepEnded = 30

func (s *jobStore) add(j *Job) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.seq++
	j.v.ID = strconv.Itoa(s.seq)
	s.list = append(s.list, j)
	ended := 0
	for _, x := range s.list {
		if x.ended() {
			ended++
		}
	}
	for i := 0; ended > keepEnded && i < len(s.list); {
		if s.list[i].ended() {
			s.list = append(s.list[:i], s.list[i+1:]...)
			ended--
			continue
		}
		i++
	}
}

func (j *Job) ended() bool {
	j.mu.Lock()
	defer j.mu.Unlock()
	return j.v.Ended != nil
}

// taken: a queued or running job will save to rel.
func (s *jobStore) taken(rel string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, j := range s.list {
		v := j.snapshot()
		if v.Ended == nil && v.File == rel {
			return true
		}
	}
	return false
}

// queued: how many jobs wait for their turn.
func (s *jobStore) queued() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.queue)
}

func (s *jobStore) get(id string) *Job {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, j := range s.list {
		if j.v.ID == id {
			return j
		}
	}
	return nil
}

func (s *jobStore) all() []JobView {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]JobView, 0, len(s.list))
	for i := len(s.list) - 1; i >= 0; i-- {
		out = append(out, s.list[i].snapshot())
	}
	return out
}

/* ------------------------------------------------------------- endpoints */

func readSpec(w http.ResponseWriter, r *http.Request) (*solve.Plan, bool) {
	body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "bad_spec", "Spec: "+err.Error())
		return nil, false
	}
	spec, err := solve.DecodeSpec(body)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "bad_spec", "Spec: "+err.Error())
		return nil, false
	}
	p, err := solve.Check(spec)
	if err != nil {
		writeErr(w, http.StatusUnprocessableEntity, "bad_spec", err.Error())
		return nil, false
	}
	return p, true
}

func (a *App) jobPlan(w http.ResponseWriter, r *http.Request) {
	p, ok := readSpec(w, r)
	if !ok {
		return
	}
	writeJSON(w, 200, map[string]any{"name": p.Spec.Name, "board": p.Spec.Board,
		"file": JobsFolder + "/" + p.Spec.Name + ".cfr", "plan": planInfo(p)})
}

func (a *App) jobStart(w http.ResponseWriter, r *http.Request) {
	p, ok := readSpec(w, r)
	if !ok {
		return
	}
	if a.Config().GameMode {
		writeError(w, ErrGameMode)
		return
	}
	a.jobs.startMu.Lock()
	abs, rel, err := a.jobPath(p.Spec.Name)
	if err != nil {
		a.jobs.startMu.Unlock()
		writeError(w, err)
		return
	}
	j := &Job{v: JobView{Name: p.Spec.Name, State: "queued", Phase: "queued", File: rel, Board: p.Spec.Board,
		Plan: planInfo(p), Started: time.Now(), History: []JobPoint{}, Warnings: []string{}}}
	a.jobs.add(j)
	a.jobs.startMu.Unlock()
	what := "solve"
	if p.Spec.BuildOnly {
		what = "build"
	}
	a.Logf("job %s: %s %s (%s, %d decisions) → %s", j.v.ID, what, p.Spec.Name, p.Spec.Board, p.Decisions, rel)
	a.enqueue(jobWork{j: j, p: p, abs: abs})
	// Give the runner a moment, so a job alone in the queue answers "running".
	for i := 0; i < 20 && j.snapshot().State == "queued" && a.jobs.queued() > 0 && !a.m.Solving(); i++ {
		time.Sleep(5 * time.Millisecond)
	}
	writeJSON(w, http.StatusAccepted, a.jobView(j))
}

// jobView: the job, with its place in the queue while it waits.
func (a *App) jobView(j *Job) map[string]any {
	v := j.snapshot()
	b, _ := json.Marshal(v)
	var out map[string]any
	_ = json.Unmarshal(b, &out)
	if v.State == "queued" {
		a.jobs.mu.Lock()
		for i, w := range a.jobs.queue {
			if w.j == j {
				out["queuePosition"] = i + 1
			}
		}
		a.jobs.mu.Unlock()
	}
	return out
}

func (a *App) enqueue(w jobWork) {
	s := &a.jobs
	s.mu.Lock()
	s.queue = append(s.queue, w)
	start := !s.draining
	s.draining = true
	s.mu.Unlock()
	if start {
		go a.drain()
	}
}

// drain runs the queued jobs one after the other.
func (a *App) drain() {
	s := &a.jobs
	for {
		s.mu.Lock()
		if len(s.queue) == 0 {
			s.draining = false
			s.mu.Unlock()
			return
		}
		w := s.queue[0]
		s.queue = s.queue[1:]
		s.mu.Unlock()
		w.j.mu.Lock()
		skip := w.j.v.State != "queued"
		if !skip {
			w.j.v.State, w.j.v.Phase, w.j.v.Started = "running", "building", time.Now()
		}
		w.j.mu.Unlock()
		if !skip {
			a.runJob(w.j, w.p, w.abs)
		}
	}
}

func (a *App) jobList(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, map[string]any{"solving": a.m.Solving(), "queued": a.jobs.queued(), "jobs": a.jobs.all()})
}

func (a *App) jobGet(w http.ResponseWriter, r *http.Request) {
	j := a.jobs.get(r.PathValue("id"))
	if j == nil {
		writeErr(w, http.StatusNotFound, "not_found", "No job "+r.PathValue("id"))
		return
	}
	writeJSON(w, 200, a.jobView(j))
}

func (a *App) jobCancel(w http.ResponseWriter, r *http.Request) {
	j := a.jobs.get(r.PathValue("id"))
	if j == nil {
		writeErr(w, http.StatusNotFound, "not_found", "No job "+r.PathValue("id"))
		return
	}
	j.mu.Lock()
	running := j.v.State == "running"
	if running {
		j.cancelled = true
	}
	if j.v.State == "queued" {
		now := time.Now()
		j.cancelled = true
		j.v.State, j.v.Phase, j.v.Ended, j.v.Error = "cancelled", "ended", &now, "Cancelled before it started."
		a.Logf("job %s: taken out of the queue", j.v.ID)
	}
	j.mu.Unlock()
	if running {
		a.m.AbortExclusive()
		a.Logf("job %s: cancel asked", r.PathValue("id"))
	}
	writeJSON(w, 200, j.snapshot())
}

// jobPath: <solves>/Claude/<name>.cfr, " (2)", " (3)"… if taken.
func (a *App) jobPath(name string) (abs, rel string, err error) {
	root := a.Config().SolvesDir
	dir := filepath.Join(root, JobsFolder)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", "", err
	}
	base := name
	for i := 1; i < 100; i++ {
		if i > 1 {
			base = fmt.Sprintf("%s (%d)", name, i)
		}
		abs = filepath.Join(dir, base+".cfr")
		rel = JobsFolder + "/" + base + ".cfr"
		if _, err := os.Stat(abs); errors.Is(err, os.ErrNotExist) && !a.jobs.taken(rel) {
			return abs, rel, nil
		}
	}
	return "", "", fmt.Errorf("too many saves named %q", name)
}

/* ------------------------------------------------------------- scripts */

// ScriptsFolder: where scripts are written, under the solves folder.
const ScriptsFolder = JobsFolder + "/scripts"

// jobScript writes a PioSOLVER script that builds (and, unless buildOnly,
// solves) each spec in turn and saves it under Claude/, for the user to run
// in PioSOLVER themselves. Nothing runs here.
func (a *App) jobScript(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name  string            `json:"name"`
		Specs []json.RawMessage `json:"specs"`
	}
	dec := json.NewDecoder(io.LimitReader(r.Body, 8<<20))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "bad_spec", "Script: "+err.Error())
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	if !solve.ValidName(req.Name) {
		writeErr(w, http.StatusUnprocessableEntity, "bad_spec", "script name: 1–80 letters, digits, spaces and ( ) _ . + -")
		return
	}
	if len(req.Specs) == 0 || len(req.Specs) > 200 {
		writeErr(w, http.StatusUnprocessableEntity, "bad_spec", "specs: 1 to 200")
		return
	}
	var plans []*solve.Plan
	for i, raw := range req.Specs {
		spec, err := solve.DecodeSpec(raw)
		if err == nil {
			var p *solve.Plan
			if p, err = solve.Check(spec); err == nil {
				plans = append(plans, p)
				continue
			}
		}
		writeErr(w, http.StatusUnprocessableEntity, "bad_spec", fmt.Sprintf("spec %d: %s", i+1, err))
		return
	}
	order := a.m.KnownHandOrder()
	if order == nil {
		if err := a.m.Do("", func(s *Session) (err error) {
			order, err = s.HandOrder()
			return err
		}); err != nil {
			writeError(w, err)
			return
		}
	}
	root := a.Config().SolvesDir
	dir := filepath.Join(root, filepath.FromSlash(ScriptsFolder))
	if err := os.MkdirAll(dir, 0o755); err != nil {
		writeError(w, err)
		return
	}
	var lines []string
	var saves []map[string]any
	seen := map[string]bool{}
	decisions := 0
	for _, p := range plans {
		oop, err := p.OOP.Vector(order, p.Board)
		if err == nil {
			var ip []float64
			if ip, err = p.IP.Vector(order, p.Board); err == nil {
				// The save: like a job's, and distinct within the script.
				abs, rel, perr := a.jobPath(p.Spec.Name)
				for n := 2; perr == nil && seen[rel]; n++ {
					abs, rel, perr = a.jobPath(fmt.Sprintf("%s (%d)", p.Spec.Name, n))
				}
				if perr != nil {
					writeError(w, perr)
					return
				}
				seen[rel] = true
				lines = append(lines, treeCommands(p, oop, ip)...)
				lines = append(lines, "build_tree", p.Spec.RakeCommand())
				if !p.Spec.BuildOnly {
					lines = append(lines, accuracyCommand(p), "go", "wait_for_solver")
				}
				lines = append(lines, `dump_tree "`+abs+`" full`)
				decisions += p.Decisions
				saves = append(saves, map[string]any{"name": p.Spec.Name, "board": p.Spec.Board, "saveAs": rel,
					"decisions": p.Decisions, "buildOnly": p.Spec.BuildOnly, "accuracyPct": p.Spec.Accuracy, "rake": p.Spec.RakeText()})
				continue
			}
		}
		writeErr(w, http.StatusUnprocessableEntity, "bad_spec", p.Spec.Name+": "+err.Error())
		return
	}
	file, rel := filepath.Join(dir, req.Name+".txt"), ScriptsFolder+"/"+req.Name+".txt"
	for i := 2; ; i++ {
		if _, err := os.Stat(file); errors.Is(err, os.ErrNotExist) {
			break
		}
		if i > 99 {
			writeError(w, fmt.Errorf("too many scripts named %q", req.Name))
			return
		}
		base := fmt.Sprintf("%s (%d)", req.Name, i)
		file, rel = filepath.Join(dir, base+".txt"), ScriptsFolder+"/"+base+".txt"
	}
	if err := os.WriteFile(file, []byte(strings.Join(lines, "\r\n")+"\r\n"), 0o644); err != nil {
		writeError(w, err)
		return
	}
	a.Logf("script %s: %d trees", rel, len(plans))
	writeJSON(w, 200, map[string]any{"file": rel, "path": file, "trees": len(plans), "decisions": decisions,
		"commands": len(lines), "saves": saves})
}

/* ---------------------------------------------------------------- the run */

func (a *App) runJob(j *Job, p *solve.Plan, abs string) {
	err := a.m.Exclusive("Solving "+p.Spec.Name, func(s *Session) error { return a.solveIn(s, j, p, abs) })
	now := time.Now()
	j.mu.Lock()
	cancelled := j.cancelled
	j.mu.Unlock()
	j.update(func(v *JobView) {
		v.Ended, v.Phase = &now, "ended"
		switch {
		case err == nil:
			v.State = "done"
		case cancelled:
			v.State, v.Error = "cancelled", "Cancelled: nothing was saved."
		case errors.Is(err, ErrGameMode) || (a.Config().GameMode && errors.Is(err, upi.ErrExited)):
			v.State, v.Error = "cancelled", "Game mode was switched on: the solve was stopped, nothing was saved."
		default:
			v.State, v.Error = "failed", err.Error()
		}
	})
	snap := j.snapshot()
	a.Logf("job %s: %s %s", snap.ID, snap.State, snap.Error)
}

func formatVector(v []float64) string {
	b := make([]byte, 0, len(v)*6)
	for i, x := range v {
		if i > 0 {
			b = append(b, ' ')
		}
		b = strconv.AppendFloat(b, x, 'g', 6, 64)
	}
	return string(b)
}

func (a *App) solveIn(s *Session, j *Job, p *solve.Plan, abs string) error {
	order, err := s.HandOrder()
	if err != nil {
		return err
	}
	oop, err := p.OOP.Vector(order, p.Board)
	if err != nil {
		return err
	}
	ip, err := p.IP.Vector(order, p.Board)
	if err != nil {
		return err
	}
	var boardCards []string
	for _, c := range p.Board {
		boardCards = append(boardCards, c.String())
	}
	s.Status("Building the tree for " + p.Spec.Name)
	for _, c := range treeCommands(p, oop, ip) {
		if err := j.stop(); err != nil {
			return err
		}
		if _, err := s.Raw(c); err != nil {
			return fmt.Errorf("building the tree: %w", err)
		}
	}
	if _, err := s.RawTimeout("build_tree", 10*time.Minute); err != nil {
		return fmt.Errorf("building the tree: %w", err)
	}
	// The rake belongs to a built tree: PioSOLVER refuses set_rake before
	// build_tree ("set_rake missing/incorrect tree").
	if _, err := s.Raw(p.Spec.RakeCommand()); err != nil {
		return fmt.Errorf("setting the rake: %w", err)
	}
	// The tree PioSOLVER built must be the planned one.
	if lines, err := s.RawTimeout("show_all_lines", 5*time.Minute); err == nil {
		if w := compareLines(p.NodeIDs, lines); w != "" {
			j.update(func(v *JobView) { v.Warnings = append(v.Warnings, w) })
		}
	} else if !isSolverErr(err) {
		return err
	}

	if !p.Spec.BuildOnly {
		if err := a.solveSlices(s, j, p); err != nil {
			return err
		}
	}

	j.update(func(v *JobView) { v.Phase = "saving" })
	s.Status("Saving " + p.Spec.Name)
	if _, err := s.RawTimeout(`dump_tree "`+abs+`" full`, 15*time.Minute); err != nil {
		return fmt.Errorf("saving: %w", err)
	}
	s.Adopt(abs, j.snapshot().File, boardCards)
	return nil
}

// treeCommands: the UPI commands that set up and describe the tree, up to
// (not including) build_tree. The rake (set_rake) comes after build_tree.
func treeCommands(p *solve.Plan, oop, ip []float64) []string {
	var board strings.Builder
	for _, c := range p.Board {
		board.WriteString(c.String())
	}
	cmds := []string{
		"set_range OOP " + formatVector(oop),
		"set_range IP " + formatVector(ip),
		"set_board " + board.String(),
		fmt.Sprintf("set_pot 0 0 %d", p.Spec.Pot),
		fmt.Sprintf("set_eff_stack %d", p.Spec.Stack),
		"clear_lines",
		"reset_tree_info",
	}
	for _, l := range p.InfoLines() {
		cmds = append(cmds, "add_info_line "+l)
	}
	for _, l := range p.Lines {
		parts := make([]string, len(l))
		for i, x := range l {
			parts[i] = strconv.Itoa(x)
		}
		cmds = append(cmds, "add_line "+strings.Join(parts, " "))
	}
	return cmds
}

func accuracyCommand(p *solve.Plan) string {
	return fmt.Sprintf("set_accuracy %s", strconv.FormatFloat(p.AccChips, 'f', -1, 64))
}

// solveSlices solves the built tree until the accuracy or the time limit.
func (a *App) solveSlices(s *Session, j *Job, p *solve.Plan) error {
	j.update(func(v *JobView) { v.Phase = "solving" })
	if _, err := s.Raw(accuracyCommand(p)); err != nil {
		return err
	}
	budget := time.Duration(p.Spec.MaxMin) * time.Minute
	var solved time.Duration
	for {
		if err := j.stop(); err != nil {
			return err
		}
		slice := time.Duration(SliceSeconds) * time.Second
		if left := budget - solved; left < slice {
			slice = left
		}
		t0 := time.Now()
		if _, err := s.Raw(fmt.Sprintf("go %d seconds", int(math.Max(1, slice.Seconds())))); err != nil {
			return fmt.Errorf("solving: %w", err)
		}
		wl, err := s.RawTimeout("wait_for_solver", slice+5*time.Minute)
		if err != nil {
			return fmt.Errorf("solving: %w", err)
		}
		// Anything else here means the solver's output got out of step
		// with the commands: stop rather than misread the next answers.
		if !strings.Contains(strings.Join(wl, "\n"), "wait_for_solver ok") {
			a.Logf("job: unexpected answer to wait_for_solver: %q", wl)
			return fmt.Errorf("solving: unexpected answer to wait_for_solver (see the log): %.200q", strings.Join(wl, " | "))
		}
		solved += time.Since(t0)
		res, err := s.Raw("calc_results")
		if err != nil {
			return fmt.Errorf("reading the results: %w", err)
		}
		r := parseResults(res)
		if r.expl == nil {
			a.Logf("job: unexpected calc_results: %q", res)
			return fmt.Errorf("reading the results: no exploitability in %.200q", strings.Join(res, " | "))
		}
		j.update(func(v *JobView) {
			v.SolveSec = math.Round(solved.Seconds())
			v.EVOOP, v.EVIP = r.evOOP, r.evIP
			if r.expl != nil {
				pct := math.Round(*r.expl/float64(p.Spec.Pot)*100*1000) / 1000
				v.ExplChips, v.ExplPct = r.expl, &pct
				v.History = append(v.History, JobPoint{Seconds: v.SolveSec, Pct: pct})
			}
		})
		snap := j.snapshot()
		msg := fmt.Sprintf("Solving %s: %ds", p.Spec.Name, int(solved.Seconds()))
		if snap.ExplPct != nil {
			msg += fmt.Sprintf(", exploitability %.2f%% of the pot (target %.2f%%)", *snap.ExplPct, p.Spec.Accuracy)
		}
		s.Status(msg)
		if r.expl != nil && *r.expl <= p.AccChips {
			break
		}
		if solved >= budget {
			j.update(func(v *JobView) {
				v.Warnings = append(v.Warnings, fmt.Sprintf("stopped at the %d-minute limit before reaching %.2f%% of the pot", p.Spec.MaxMin, p.Spec.Accuracy))
			})
			break
		}
	}
	return nil
}

// stop: the job was cancelled (checked between commands).
func (j *Job) stop() error {
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.cancelled {
		return errors.New("cancelled")
	}
	return nil
}

type results struct{ evOOP, evIP, expl *float64 }

// parseResults reads calc_results: "EV OOP: 41.2", "EV IP: 46.8", …,
// "Exploitable for: 0.123" (chips).
func parseResults(lines []string) results {
	var r results
	num := func(l string) *float64 {
		i := strings.LastIndexByte(l, ':')
		if i < 0 {
			return nil
		}
		f := strings.Fields(l[i+1:])
		if len(f) == 0 {
			return nil
		}
		v, err := strconv.ParseFloat(strings.TrimSuffix(f[0], "%"), 64)
		if err != nil || math.IsNaN(v) {
			return nil
		}
		return &v
	}
	for _, l := range lines {
		t := strings.ToLower(strings.TrimSpace(l))
		switch {
		case strings.HasPrefix(t, "ev oop"):
			r.evOOP = num(l)
		case strings.HasPrefix(t, "ev ip"):
			r.evIP = num(l)
		case strings.HasPrefix(t, "exploitable"):
			r.expl = num(l)
		}
	}
	return r
}

// compareLines: "" when show_all_lines lists exactly the planned nodes, else
// a warning with the counts and a few differences.
func compareLines(want []string, got []string) string {
	g := map[string]bool{}
	for _, l := range got {
		if t := strings.TrimSpace(l); t != "" {
			g[t] = true
		}
	}
	w := map[string]bool{}
	var missing, extra []string
	for _, id := range want {
		w[id] = true
		if !g[id] {
			missing = append(missing, id)
		}
	}
	for id := range g {
		if !w[id] {
			extra = append(extra, id)
		}
	}
	if len(missing) == 0 && len(extra) == 0 {
		return ""
	}
	cut := func(s []string) []string {
		if len(s) > 3 {
			return s[:3]
		}
		return s
	}
	return fmt.Sprintf("the tree PioSOLVER built differs from the plan: %d nodes planned, %d built; missing %v, extra %v",
		len(w), len(g), cut(missing), cut(extra))
}
