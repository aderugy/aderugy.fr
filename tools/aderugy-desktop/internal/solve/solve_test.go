package solve

import (
	"math"
	"strconv"
	"strings"
	"testing"
)

const arthurOOP = "77,66,55,44,33,22,ATo,A9s,A9o,A8s,A8o,A7s,A7o,A6s,A6o,A2s,KJo,KTo,K9s,K9o,K8s,K8o,K7s,K6s,K5s,K4s,K3s,K2s,QJo,QTo,Q9s,Q9o,Q8s,Q8o,Q7s,Q6s,Q5s,Q4s,Q3s,Q2s,JTo,J9s,J9o,J8s,J8o,J7s,J6s,T9o,T8s,T8o,T7s,T6s,98o,97s,96s,87o,86s,85s,75s,74s,64s,54s,53s,43s,99:0.75,88:0.9,AJo:0.25,A5s:0.75,A5o:0.75,A4s:0.75,A4o:0.25,A3s:0.75,A3o:0.25,A2o:0.25,KQo:0.5,KJs:0.25,KTs:0.75,K7o:0.1,QJs:0.75,QTs:0.9,Q7o:0.1,JTs:0.75,J7o:0.1,J5s:0.5,J4s:0.1,J3s:0.1,J2s:0.1,T9s:0.75,T7o:0.1,98s:0.75,97o:0.1,95s:0.1,87s:0.75,86o:0.1,84s:0.1,76s:0.75,76o:0.5,73s:0.1,65s:0.75,65o:0.25,63s:0.75,54o:0.1,52s:0.75,42s:0.75,32s:0.1"
const arthurIP = "AA,KK,QQ,JJ,TT,99,88,77,66,55,44,33,22,AKs,AQs,AJs,ATs,A9s,A8s,A7s,A6s,A5s,A4s,A3s,A2s,KQs,KJs,KTs,K9s,K8s,K7s,K6s,K5s,K4s,K3s,K2s,QJs,QTs,Q9s,Q8s,Q7s,Q6s,Q5s,Q4s,Q3s,JTs,J9s,J8s,J7s,J6s,T9s,T8s,T7s,T6s,98s,97s,96s,87s,86s,76s,75s,65s,54s,AKo,AQo,AJo,ATo,A9o,A8o,A7o,A6o,A5o,A4o,A3o,A2o,KQo,KJo,KTo,K9o,QJo,QTo,Q9o,JTo,J9o,T9o,T8o"

func TestParseRange(t *testing.T) {
	cases := map[string]float64{
		"AA": 6, "AKs": 4, "AKo": 12, "AK": 16, "AsKh": 1, "QQ:0.5": 3,
		"99-66": 24, "A9s-A6s": 16, "TT+": 30, "A9s+": 20, "KTo+": 36, "AA,AA:0.5": 3,
	}
	for in, want := range cases {
		r, err := ParseRange(in)
		if err != nil {
			t.Fatalf("%s: %v", in, err)
		}
		if got := r.Combos(nil); math.Abs(got-want) > 1e-9 {
			t.Errorf("%s: %v combos, want %v", in, got, want)
		}
	}
	for _, bad := range []string{"", "AKx", "A1s", "AA:2", "QQs", "AsAs", "A9s-K2s"} {
		if _, err := ParseRange(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
	// The board blocks combos.
	board, _ := ParseBoard("As7s2h4c")
	r, _ := ParseRange("AA,77")
	if got := r.Combos(board); got != 6 {
		t.Errorf("AA,77 on As7s2h4c: %v combos, want 3+3", got)
	}
}

func TestVectorOrder(t *testing.T) {
	var order []string // the solver's order: 2d2c 2h2c … AsAh
	for a := 0; a < 52; a++ {
		for b := 0; b < a; b++ {
			hi, lo := Card{a / 4, a % 4}, Card{b / 4, b % 4}
			order = append(order, makeCombo(hi, lo).String())
		}
	}
	if len(order) != 1326 || order[0] != "2d2c" || order[1325] != "AsAh" || order[6] != "3c2c" {
		t.Fatalf("order %v … %v", order[:7], order[1325])
	}
	board, _ := ParseBoard("As7s2h4c")
	r, _ := ParseRange("AhKh:0.5,AsKs,72o")
	v, err := r.Vector(order, board)
	if err != nil {
		t.Fatal(err)
	}
	sum, n := 0.0, 0
	for _, x := range v {
		sum += x
		if x > 0 {
			n++
		}
	}
	// AsKs is blocked, and 72o loses the 7s and the 2h: 7 ∈ {c,d,h}, 2 ∈ {c,d,s},
	// suits differ: 3·3 − 2 (7c2c, 7d2d) = 7 combos; + AhKh at 0.5.
	if n != 8 || math.Abs(sum-7.5) > 1e-9 {
		t.Errorf("vector: %d combos, sum %v", n, sum)
	}
}

func TestPlanArthurTurn(t *testing.T) {
	p, err := Check(Spec{Name: "As7s2h4c x-x flop", Board: "As7s2h4c", OOPRange: arthurOOP, IPRange: arthurIP, Pot: 88, Stack: 960})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(p.Streets, ",") != "turn,river" || p.AccChips != 0.22 || p.Spec.MaxMin != 20 {
		t.Fatalf("plan %+v", p)
	}
	ids := map[string]bool{}
	for _, id := range p.NodeIDs {
		if ids[id] {
			t.Fatalf("id twice: %s", id)
		}
		ids[id] = true
	}
	if !ids["r"] || !ids["r:0"] || !ids["r:0:c"] || !ids["r:0:c:c"] || !ids["r:0:c:c:c"] || !ids["r:0:c:c:c:c"] {
		t.Fatal("check-down line missing")
	}
	// Turn: OOP bets 50 % (44) and 100 % (88); IP after a check 33/75/150 % (29, 66, 132).
	for _, id := range []string{"r:0:b44", "r:0:b88", "r:0:c:b29", "r:0:c:b66", "r:0:c:b132", "r:0:b44:b132", "r:0:b44:f", "r:0:b44:c"} {
		if !ids[id] {
			t.Errorf("%s missing", id)
		}
	}
	// Every line is a path of the tree, and ends on a call or check.
	for _, l := range p.Lines {
		if len(l) < 2 {
			t.Fatalf("short line %v", l)
		}
		if l[len(l)-1] > 960 {
			t.Fatalf("line over the stack: %v", l)
		}
	}
	if p.Lines[0][0] != 0 {
		t.Errorf("first line %v", p.Lines[0])
	}
	t.Logf("decisions %d, terminals %d, lines %d, ids %d, combos OOP %.1f IP %.1f, sizes %v",
		p.Decisions, p.Terminals, len(p.Lines), len(p.NodeIDs), p.OOPCombos, p.IPCombos, p.BetSizes)
	if p.Decisions > 5000 {
		t.Errorf("tree bigger than expected: %d decisions", p.Decisions)
	}
}

func TestLineNumbers(t *testing.T) {
	// The docs' example: "0 30 30 30 90" = check, bet 30, call, (turn) check, bet to 90.
	p, err := Check(Spec{Name: "x", Board: "Ah7d2c", OOPRange: "AA", IPRange: "KK", Pot: 90, Stack: 1000,
		Tree: &Tree{Flop: &Street{IPBets: []float64{33.4}}, Turn: &Street{IPBets: []float64{40}}, River: &Street{}}})
	if err != nil {
		t.Fatal(err)
	}
	want := "0 30 30 30 90"
	for _, l := range p.Lines {
		var s []string
		for _, x := range l {
			s = append(s, strconv.Itoa(x))
		}
		if strings.HasPrefix(strings.Join(s, " "), want) {
			return
		}
	}
	t.Fatalf("no line starting with %q among %d", want, len(p.Lines))
}

func TestCheckErrors(t *testing.T) {
	ok := Spec{Name: "a", Board: "As7s2h4c", OOPRange: "AA", IPRange: "KK", Pot: 88, Stack: 960}
	for name, mut := range map[string]func(*Spec){
		"name":     func(s *Spec) { s.Name = "../x" },
		"board":    func(s *Spec) { s.Board = "AsAs7d" },
		"range":    func(s *Spec) { s.OOPRange = "AX" },
		"pot":      func(s *Spec) { s.Pot = 0 },
		"accuracy": func(s *Spec) { s.Accuracy = 9 },
		"blocked":  func(s *Spec) { s.OOPRange = "AsKs" },
		"raise":    func(s *Spec) { s.Tree = &Tree{Turn: &Street{OOPRaises: []float64{1}}} },
	} {
		s := ok
		mut(&s)
		if _, err := Check(s); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if _, err := Check(ok); err != nil {
		t.Fatal(err)
	}
}

func TestRake(t *testing.T) {
	ok := Spec{Name: "a", Board: "As7s2h4c", OOPRange: "AA", IPRange: "KK", Pot: 88, Stack: 960}
	p, err := Check(ok)
	if err != nil || ok.RakeCommand() != "set_rake 0 0" || ok.RakeText() != "none" || p.Spec.Accuracy != 0.25 {
		t.Fatalf("no rake: %v %q", err, ok.RakeCommand())
	}
	r := ok
	r.RakePct, r.RakeCap = 5.5, 40
	p, err = Check(r)
	if err != nil {
		t.Fatal(err)
	}
	if r.RakeCommand() != "set_rake 0.055 40" || r.RakeText() != "5.5% capped at 40 chips" {
		t.Fatalf("rake %q %q", r.RakeCommand(), r.RakeText())
	}
	info := strings.Join(p.InfoLines(), "\n")
	if !strings.Contains(info, "#Rake.Enabled#True") || !strings.Contains(info, "#Rake.Fraction#0.055") || !strings.Contains(info, "#Rake.Cap#40") {
		t.Fatalf("info lines:\n%s", info)
	}
	for _, bad := range []Spec{{RakePct: 5.5}, {RakeCap: 40}, {RakePct: 12, RakeCap: 40}, {RakePct: -1, RakeCap: 40}} {
		s := ok
		s.RakePct, s.RakeCap = bad.RakePct, bad.RakeCap
		if _, err := Check(s); err == nil {
			t.Errorf("rake %v/%d accepted", bad.RakePct, bad.RakeCap)
		}
	}
}

func TestDecodeSpecNumbersAsText(t *testing.T) {
	s, err := DecodeSpec([]byte(`{"name":"a","board":"AdTs5h","oopRange":"AA","ipRange":"KK","pot":"210","stack":900,
		"accuracyPct":"0,1","maxMinutes":"60","rakePct":"5.5%","rakeCap":"40",
		"tree":"{\"flop\":{\"oopBets\":[\"33\",75],\"ipBets\":[33]},\"maxBetsPerStreet\":\"3\"}"}`))
	if err != nil {
		t.Fatal(err)
	}
	if s.Pot != 210 || s.Accuracy != 0.1 || s.MaxMin != 60 || s.RakePct != 5.5 || s.RakeCap != 40 ||
		s.Tree == nil || s.Tree.Flop.OOPBets[0] != 33 || s.Tree.MaxBets != 3 {
		t.Fatalf("decoded %+v tree %+v", s, s.Tree)
	}
	if _, err := Check(s); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{`{"name":"a","rakeCap":"quarante"}`, `{"name":"a","unknown":1}`, `{"name":"a","rakeCap":40.5}`} {
		if _, err := DecodeSpec([]byte(bad)); err == nil {
			t.Errorf("%s accepted", bad)
		}
	}
}
