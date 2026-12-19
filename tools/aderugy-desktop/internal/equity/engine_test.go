package equity

import (
	"context"
	"math"
	"testing"
	"time"
)

func mustRange(t testing.TB, s string) *Range {
	t.Helper()
	r, err := ParseRange(s)
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func mustCards(t testing.TB, s string) []Card {
	t.Helper()
	c, err := ParseCards(s)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

// brute: every tuple × every runout, no cleverness.
func brute(t *testing.T, s Spot) []Stats {
	j, err := prepare(s)
	if err != nil {
		t.Fatal(err)
	}
	n := len(j.lists)
	sh, wi, ti := make([]float64, n), make([]float64, n), make([]float64, n)
	var den float64
	ros := runouts(j.deck, j.need)
	pick := make([]WeightedCombo, n)
	var rec func(p int, used uint64, w float64)
	rec = func(p int, used uint64, w float64) {
		if p == n {
			for _, ro := range ros {
				var m uint64
				for _, c := range ro[:j.need] {
					m |= 1 << c
				}
				if m&used != 0 {
					continue
				}
				vs := make([]uint32, n)
				best, k := uint32(0), 0
				for q := range pick {
					cs := append(append([]Card{}, j.board...), ro[:j.need]...)
					cs = append(cs, pick[q].Combo.Hi, pick[q].Combo.Lo)
					vs[q] = Eval(HandOf(cs...))
					if vs[q] > best {
						best, k = vs[q], 1
					} else if vs[q] == best {
						k++
					}
				}
				den += w
				for q := range pick {
					if vs[q] == best {
						sh[q] += w / float64(k)
						if k == 1 {
							wi[q] += w
						} else {
							ti[q] += w
						}
					}
				}
			}
			return
		}
		for _, wc := range j.lists[p] {
			if wc.Combo.Mask()&used == 0 {
				pick[p] = wc
				rec(p+1, used|wc.Combo.Mask(), w*wc.Weight)
			}
		}
	}
	rec(0, 0, 1)
	out := make([]Stats, n)
	for q := range out {
		out[q] = Stats{sh[q] / den, wi[q] / den, ti[q] / den}
	}
	return out
}

func near(a, b, tol float64) bool { return math.Abs(a-b) <= tol }

func checkStats(t *testing.T, label string, got []PlayerResult, want []Stats, tol float64) {
	t.Helper()
	for p := range want {
		g := got[p].Stats
		if !near(g.Equity, want[p].Equity, tol) || !near(g.Win, want[p].Win, tol) || !near(g.Tie, want[p].Tie, tol) {
			t.Errorf("%s player %d: got %+v, want %+v", label, p+1, g, want[p])
		}
	}
}

func TestExactMatchesBruteForce(t *testing.T) {
	cases := []struct {
		name   string
		ranges []string
		board  string
		dead   string
	}{
		{"HU turn ranges with weights", []string{"AA,KK:0.5,AhKh,QJs,T9s", "KK+,AQs:0.3,JTs,98s,[25]77-55[/25]"}, "Ks7h2c9s", ""},
		{"HU river, ties", []string{"AK,AQ", "AK,KQ:0.7,22"}, "2s3d4h5c9s", ""},
		{"HU flop small", []string{"AsKs,QhQd", "JJ,AhQh"}, "Kh8s3s", "2d"},
		{"3-way turn", []string{"AhKh", "QQ,JJ", "T9s,KQs"}, "Kd9h4s2c", ""},
		{"4-way river", []string{"AA", "KK", "QQ,JJ", "AK"}, "2c7d8hTs3s", ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s := Spot{Board: mustCards(t, tc.board)}
			if tc.dead != "" {
				s.Dead = mustCards(t, tc.dead)
			}
			for _, r := range tc.ranges {
				s.Ranges = append(s.Ranges, mustRange(t, r))
			}
			want := brute(t, s)
			res, err := Calculate(context.Background(), s, Options{Method: Exact})
			if err != nil {
				t.Fatal(err)
			}
			checkStats(t, "exact", res.Players, want, 1e-9)
			// Monte Carlo agrees within a few standard errors.
			mc, err := Calculate(context.Background(), s, Options{Method: MonteCarlo, Seed: 7, TargetStdErr: 0.002})
			if err != nil {
				t.Fatal(err)
			}
			checkStats(t, "montecarlo", mc.Players, want, 0.012)
		})
	}
}

func TestPerComboSumsToPlayer(t *testing.T) {
	s := Spot{Ranges: []*Range{mustRange(t, "TT+,AK,KQs"), mustRange(t, "random")}, Board: mustCards(t, "Qs8d3c")}
	res, err := Calculate(context.Background(), s, Options{})
	if err != nil {
		t.Fatal(err)
	}
	if res.Method != Exact {
		t.Fatalf("method %s", res.Method)
	}
	p := res.Players[0]
	if len(p.Detail) == 0 || len(p.Hands) == 0 {
		t.Fatal("no detail")
	}
	// Each combo of the hero meets the same number of villain combos x runouts
	// here (a full range villain, unweighted hero), so the plain mean of combo
	// equities is the player's equity.
	var sum float64
	for _, c := range p.Detail {
		sum += c.Equity
	}
	if mean := sum / float64(len(p.Detail)); !near(mean, p.Equity, 1e-9) {
		t.Fatalf("mean of combos %.6f, player %.6f", mean, p.Equity)
	}
	if !near(res.Players[0].Equity+res.Players[1].Equity, 1, 1e-9) {
		t.Fatal("equities don't add up to 1")
	}
}

func TestPreflopHandVsHand(t *testing.T) {
	// AhAs vs KdKc on 1,712,304 boards: 81.06 % won, 0.38 % tied, 81.26 % equity
	// (the site's own evaluator, src/lib/live/allin.ts, gives the same to the last digit).
	s := Spot{Ranges: []*Range{mustRange(t, "AhAs"), mustRange(t, "KdKc")}}
	res, err := Calculate(context.Background(), s, Options{})
	if err != nil {
		t.Fatal(err)
	}
	if res.Method != Exact || res.Runouts != 1712304 {
		t.Fatalf("%s, %d runouts", res.Method, res.Runouts)
	}
	a := res.Players[0]
	if !near(a.Equity, 0.8125548967940273, 1e-12) || !near(a.Win, 0.81065, 0.0001) || !near(a.Tie, 0.00382, 0.0001) {
		t.Fatalf("AA vs KK %+v", a.Stats)
	}
	if testing.Verbose() {
		t.Logf("AA vs KK %+v in %d ms", a.Stats, res.Elapsed)
	}
}

func TestPreflopRangesUseMonteCarlo(t *testing.T) {
	s := Spot{Ranges: []*Range{mustRange(t, "22+,A2s+,K9s+,QTs+,ATo+,KJo+"), mustRange(t, "random")}}
	res, err := Calculate(context.Background(), s, Options{MaxDuration: 2 * time.Second, Seed: 3})
	if err != nil {
		t.Fatal(err)
	}
	if res.Method != MonteCarlo || res.Players[0].StdErr > 0.002 {
		t.Fatalf("%s, stderr %.4f after %d samples", res.Method, res.Players[0].StdErr, res.Samples)
	}
	if e := res.Players[0].Equity; e < 0.6 || e > 0.7 {
		t.Fatalf("top ~20%% vs random: %.4f", e)
	}
}

func TestNoDeal(t *testing.T) {
	s := Spot{Ranges: []*Range{mustRange(t, "AhAs"), mustRange(t, "AhAd")}}
	if _, err := Calculate(context.Background(), s, Options{Method: Exact}); err != ErrNoDeal {
		t.Fatalf("exact: %v", err)
	}
	if _, err := Calculate(context.Background(), s, Options{Method: MonteCarlo}); err != ErrNoDeal {
		t.Fatalf("montecarlo: %v", err)
	}
	s = Spot{Ranges: []*Range{mustRange(t, "AhKh"), mustRange(t, "QQ")}, Board: mustCards(t, "Ah2c3d")}
	s.Dead = mustCards(t, "Kh")
	if _, err := Calculate(context.Background(), s, Options{}); err == nil {
		t.Fatal("hero's card dead: no error")
	}
}

func TestCancel(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	s := Spot{Ranges: []*Range{mustRange(t, "random"), mustRange(t, "random"), mustRange(t, "random")}}
	if _, err := Calculate(ctx, s, Options{}); err == nil {
		t.Fatal("no error after cancel")
	}
}

func BenchmarkFlopRangeVsRange(b *testing.B) {
	s := Spot{Ranges: []*Range{mustRange(b, "22+,A2s+,K2s+,Q6s+,J7s+,T7s+,97s+,86s+,75s+,65s,54s,A2o+,K9o+,QTo+,JTo"), mustRange(b, "random")}, Board: mustCards(b, "Ks7d2c")}
	for i := 0; i < b.N; i++ {
		if _, err := Calculate(context.Background(), s, Options{Method: Exact}); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkPreflopHandVsRange(b *testing.B) {
	s := Spot{Ranges: []*Range{mustRange(b, "AhKh"), mustRange(b, "TT+,AQs+,AKo")}}
	for i := 0; i < b.N; i++ {
		if _, err := Calculate(context.Background(), s, Options{Method: Exact}); err != nil {
			b.Fatal(err)
		}
	}
}
