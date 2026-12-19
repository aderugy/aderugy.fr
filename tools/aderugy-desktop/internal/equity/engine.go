package equity

import (
	"context"
	"errors"
	"fmt"
	"math"
	"math/rand/v2"
	"runtime"
	"slices"
	"sync"
	"time"
)

// Spot is what Calculate is asked: two to ten ranges (a hand is a range of one
// combo), the board so far (0, 3, 4 or 5 cards) and cards known to be out.
type Spot struct {
	Ranges []*Range
	Board  []Card
	Dead   []Card
}

// Method of a calculation.
const (
	Auto       = "auto"
	Exact      = "exact"
	MonteCarlo = "montecarlo"
)

// Options tune Calculate. The zero value is fine.
type Options struct {
	// Method: Auto (default), Exact or MonteCarlo.
	Method string
	// ExactBudget: Auto stays exact while the estimated work is under this
	// many steps (default 1.5e8, about half a second on four cores: a flop
	// range vs range takes 50 ms, preflop hand vs hand 0.3 s).
	ExactBudget float64
	// MaxDuration caps a Monte Carlo run (default 3 s).
	MaxDuration time.Duration
	// TargetStdErr stops a Monte Carlo run once every player's equity is
	// known to this standard error (default 0.0005, i.e. ±0.05 %).
	TargetStdErr float64
	// MaxSamples caps a Monte Carlo run (default 500 million).
	MaxSamples int64
	// Seed makes a Monte Carlo run repeatable (0: random).
	Seed uint64
	// Workers: goroutines (default: one per CPU).
	Workers int
}

// Stats are equities, as shares of the pot (Equity) and of deals won alone
// (Win) or tied (Tie), all 0–1.
type Stats struct {
	Equity float64 `json:"equity"`
	Win    float64 `json:"win"`
	Tie    float64 `json:"tie"`
}

// ComboResult is one combo of a player's range.
type ComboResult struct {
	Combo  string  `json:"combo"`
	Hand   string  `json:"hand"`
	Weight float64 `json:"weight"`
	Stats
}

// HandResult is one hand class (AKs) of a player's range, its combos together.
type HandResult struct {
	Hand string `json:"hand"`
	// Combos: weighted combos of the class left once the board and dead cards are out.
	Combos float64 `json:"combos"`
	Stats
}

// PlayerResult is one player's equity, and its parts.
type PlayerResult struct {
	Stats
	// Combos: weighted combos left once the board and dead cards are out.
	Combos float64 `json:"combos"`
	// StdErr of Equity (0 when exact).
	StdErr float64       `json:"stdErr"`
	Hands  []HandResult  `json:"hands"`
	Detail []ComboResult `json:"combosDetail"`
}

// Result of Calculate.
type Result struct {
	Players []PlayerResult `json:"players"`
	Method  string         `json:"method"`
	// Runouts enumerated (exact) or deals drawn (Monte Carlo).
	Runouts int64 `json:"runouts,omitempty"`
	Samples int64 `json:"samples,omitempty"`
	Elapsed int64 `json:"ms"`
}

// ErrNoDeal: the ranges, board and dead cards leave no way to deal every
// player a hand.
var ErrNoDeal = errors.New("these ranges can't all be dealt together on this board")

// prepared spot
type job struct {
	lists [][]WeightedCombo
	board []Card
	deck  []Card // cards the board can still get: not on it, dead, or held by a player for sure
	need  int    // board cards to come
	out   uint64 // board + dead
}

func prepare(s Spot) (*job, error) {
	n := len(s.Ranges)
	if n < 2 || n > 10 {
		return nil, fmt.Errorf("2 to 10 players, not %d", n)
	}
	switch len(s.Board) {
	case 0, 3, 4, 5:
	default:
		return nil, fmt.Errorf("a board has 0, 3, 4 or 5 cards, not %d", len(s.Board))
	}
	bm, dm := maskOf(s.Board), maskOf(s.Dead)
	if bm&dm != 0 {
		return nil, errors.New("a dead card is on the board")
	}
	j := &job{board: s.Board, need: 5 - len(s.Board), out: bm | dm}
	// Cards every combo of a player holds (a single hand, or "Ax" type
	// ranges) are out for everyone else and for the board.
	held := make([]uint64, n)
	var known uint64
	for i, r := range s.Ranges {
		if r == nil {
			return nil, fmt.Errorf("player %d has no range", i+1)
		}
		common := ^uint64(0)
		for _, wc := range r.Weighted(j.out) {
			common &= wc.Combo.Mask()
		}
		if common == ^uint64(0) {
			common = 0
		}
		held[i] = common
		if known&common != 0 {
			return nil, ErrNoDeal
		}
		known |= common
	}
	for c := Card(0); c < 52; c++ {
		if (j.out|known)&(1<<c) == 0 {
			j.deck = append(j.deck, c)
		}
	}
	if len(j.deck) < j.need {
		return nil, errors.New("not enough cards left to deal")
	}
	for i, r := range s.Ranges {
		l := r.Weighted(j.out | (known &^ held[i]))
		if len(l) == 0 {
			return nil, fmt.Errorf("player %d: no combo left once the board and dead cards are out", i+1)
		}
		j.lists = append(j.lists, l)
	}
	return j, nil
}

func binom(n, k int) float64 {
	v := 1.0
	for i := 0; i < k; i++ {
		v = v * float64(n-i) / float64(i+1)
	}
	return v
}

// exactCost estimates the work of an exact run, in steps of about the
// cost of one hand evaluation.
func (j *job) exactCost() float64 {
	runouts := binom(len(j.deck), j.need)
	sum, prod := 0.0, 1.0
	for _, l := range j.lists {
		n := float64(len(l))
		sum += n
		prod *= n
	}
	if len(j.lists) == 2 {
		// an evaluation per combo, then two sorts and two sweeps
		return runouts * (sum*(2+math.Log2(sum+1)/2) + 60)
	}
	return runouts * (sum + prod*float64(len(j.lists))/4 + 60)
}

// Calculate the equities of a spot.
func Calculate(ctx context.Context, s Spot, o Options) (*Result, error) {
	t0 := time.Now()
	j, err := prepare(s)
	if err != nil {
		return nil, err
	}
	if o.ExactBudget <= 0 {
		o.ExactBudget = 1.5e8
	}
	if o.MaxDuration <= 0 {
		o.MaxDuration = 3 * time.Second
	}
	if o.TargetStdErr <= 0 {
		o.TargetStdErr = 0.0005
	}
	if o.MaxSamples <= 0 {
		o.MaxSamples = 500_000_000
	}
	if o.Workers <= 0 {
		o.Workers = runtime.NumCPU()
	}
	method := o.Method
	switch method {
	case "", Auto:
		method = MonteCarlo
		if j.exactCost() <= o.ExactBudget {
			method = Exact
		}
	case Exact, MonteCarlo:
	default:
		return nil, fmt.Errorf("unknown method %q", o.Method)
	}
	res := &Result{Method: method}
	var accs []*acc
	var stderr []float64
	if method == Exact {
		accs, res.Runouts, err = j.exact(ctx, o.Workers)
	} else {
		accs, stderr, res.Samples, err = j.monteCarlo(ctx, o)
	}
	if err != nil {
		return nil, err
	}
	res.Players = j.results(accs, stderr)
	if res.Players == nil {
		return nil, ErrNoDeal
	}
	res.Elapsed = time.Since(t0).Milliseconds()
	return res, nil
}

/* ---------------------------------------------------------- accumulators */

// acc: per combo of one player's list, weighted sums of pot share, sole
// wins, ties, and of the deals counted (den).
type acc struct{ share, win, tie, den []float64 }

func newAccs(j *job) []*acc {
	out := make([]*acc, len(j.lists))
	for p, l := range j.lists {
		n := len(l)
		out[p] = &acc{make([]float64, n), make([]float64, n), make([]float64, n), make([]float64, n)}
	}
	return out
}

func (a *acc) add(b *acc) {
	for i := range a.den {
		a.share[i] += b.share[i]
		a.win[i] += b.win[i]
		a.tie[i] += b.tie[i]
		a.den[i] += b.den[i]
	}
}

func merge(parts [][]*acc) []*acc {
	out := parts[0]
	for _, p := range parts[1:] {
		for i := range out {
			out[i].add(p[i])
		}
	}
	return out
}

func ratio(s, w, t, d float64) Stats {
	if d <= 0 {
		return Stats{}
	}
	return Stats{s / d, w / d, t / d}
}

func (j *job) results(accs []*acc, stderr []float64) []PlayerResult {
	out := make([]PlayerResult, len(j.lists))
	for p, l := range j.lists {
		a := accs[p]
		var S, W, T, D, combos float64
		type agg struct{ s, w, t, d, c float64 }
		hands := map[string]*agg{}
		var order []string
		pr := &out[p]
		for i, wc := range l {
			S += a.share[i]
			W += a.win[i]
			T += a.tie[i]
			D += a.den[i]
			combos += wc.Weight
			h := wc.Combo.Hand()
			g := hands[h]
			if g == nil {
				g = &agg{}
				hands[h] = g
				order = append(order, h)
			}
			g.s += a.share[i]
			g.w += a.win[i]
			g.t += a.tie[i]
			g.d += a.den[i]
			g.c += wc.Weight
			if a.den[i] > 0 {
				pr.Detail = append(pr.Detail, ComboResult{wc.Combo.String(), h, wc.Weight, ratio(a.share[i], a.win[i], a.tie[i], a.den[i])})
			}
		}
		if D <= 0 {
			return nil
		}
		pr.Stats = ratio(S, W, T, D)
		pr.Combos = combos
		if stderr != nil {
			pr.StdErr = stderr[p]
		}
		for _, h := range order {
			g := hands[h]
			if g.d > 0 {
				pr.Hands = append(pr.Hands, HandResult{h, g.c, ratio(g.s, g.w, g.t, g.d)})
			}
		}
	}
	return out
}

/* ----------------------------------------------------------------- exact */

// runouts lists every set of need cards from deck.
func runouts(deck []Card, need int) [][5]Card {
	var out [][5]Card
	var cur [5]Card
	var walk func(from, depth int)
	walk = func(from, depth int) {
		if depth == need {
			out = append(out, cur)
			return
		}
		for i := from; i <= len(deck)-(need-depth); i++ {
			cur[depth] = deck[i]
			walk(i+1, depth+1)
		}
	}
	walk(0, 0)
	return out
}

type valued struct {
	v uint32
	i int32 // index in the player's list
}

func (j *job) exact(ctx context.Context, workers int) ([]*acc, int64, error) {
	ros := runouts(j.deck, j.need)
	base := HandOf(j.board...)
	parts := make([][]*acc, workers)
	var wg sync.WaitGroup
	var cancelled bool
	var mu sync.Mutex
	for w := 0; w < workers; w++ {
		parts[w] = newAccs(j)
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			accs := parts[w]
			vals := make([][]valued, len(j.lists))
			hu := newHUScratch()
			for k := w; k < len(ros); k += workers {
				if k%1024 == w && ctx.Err() != nil {
					mu.Lock()
					cancelled = true
					mu.Unlock()
					return
				}
				h := base
				var m uint64
				for _, c := range ros[k][:j.need] {
					h.Add(c)
					m |= 1 << c
				}
				for p, l := range j.lists {
					vs := vals[p][:0]
					for i, wc := range l {
						if wc.Combo.Mask()&m != 0 {
							continue
						}
						hh := h
						hh.Add(wc.Combo.Hi)
						hh.Add(wc.Combo.Lo)
						vs = append(vs, valued{Eval(hh), int32(i)})
					}
					vals[p] = vs
				}
				if len(j.lists) == 2 {
					hu.sweep(j.lists[0], vals[0], j.lists[1], vals[1], accs[0])
					hu.sweep(j.lists[1], vals[1], j.lists[0], vals[0], accs[1])
				} else {
					j.tuples(vals, accs)
				}
			}
		}(w)
	}
	wg.Wait()
	if cancelled {
		return nil, 0, ctx.Err()
	}
	return merge(parts), int64(len(ros)), nil
}

// huScratch: the villain's weights by card and combo for one runout.
type huScratch struct {
	card, lessCard, eqCard [52]float64
	byIdx                  [1326]float64
}

func newHUScratch() *huScratch { return &huScratch{} }

// sweep adds, for each of hero's combos on this runout, the villain weight
// it beats, ties and faces, removing the villain combos that share a card
// with it by inclusion–exclusion: those sharing card a, those sharing card b,
// plus the one sharing both (the same combo, which always ties).
func (s *huScratch) sweep(hl []WeightedCombo, hv []valued, vl []WeightedCombo, vv []valued, a *acc) {
	if len(hv) == 0 || len(vv) == 0 {
		return
	}
	cmp := func(x, y valued) int {
		switch {
		case x.v < y.v:
			return -1
		case x.v > y.v:
			return 1
		}
		return 0
	}
	slices.SortFunc(hv, cmp)
	slices.SortFunc(vv, cmp)
	var tot float64
	for _, x := range vv {
		wc := vl[x.i]
		w := wc.Weight
		tot += w
		s.card[wc.Combo.Hi] += w
		s.card[wc.Combo.Lo] += w
		s.byIdx[wc.Combo.Index()] = w
	}
	var lessTot, eqTot float64
	j, eqStart, eqEnd := 0, 0, 0
	curV := uint32(math.MaxUint32)
	for _, x := range hv {
		if x.v != curV {
			curV = x.v
			// clear the previous tie group, move it below if it is lower
			for k := eqStart; k < eqEnd; k++ {
				c := vl[vv[k].i].Combo
				s.eqCard[c.Hi], s.eqCard[c.Lo] = 0, 0
			}
			eqTot = 0
			for j < len(vv) && vv[j].v < curV {
				wc := vl[vv[j].i]
				lessTot += wc.Weight
				s.lessCard[wc.Combo.Hi] += wc.Weight
				s.lessCard[wc.Combo.Lo] += wc.Weight
				j++
			}
			eqStart = j
			eqEnd = j
			for eqEnd < len(vv) && vv[eqEnd].v == curV {
				wc := vl[vv[eqEnd].i]
				eqTot += wc.Weight
				s.eqCard[wc.Combo.Hi] += wc.Weight
				s.eqCard[wc.Combo.Lo] += wc.Weight
				eqEnd++
			}
		}
		wc := hl[x.i]
		hi, lo, same := wc.Combo.Hi, wc.Combo.Lo, s.byIdx[wc.Combo.Index()]
		den := tot - s.card[hi] - s.card[lo] + same
		if den <= 0 {
			continue
		}
		less := lessTot - s.lessCard[hi] - s.lessCard[lo]
		eq := eqTot - s.eqCard[hi] - s.eqCard[lo] + same
		w := wc.Weight
		i := x.i
		a.share[i] += w * (less + eq/2)
		a.win[i] += w * less
		a.tie[i] += w * eq
		a.den[i] += w * den
	}
	// reset
	for k := eqStart; k < eqEnd; k++ {
		c := vl[vv[k].i].Combo
		s.eqCard[c.Hi], s.eqCard[c.Lo] = 0, 0
	}
	for _, x := range vv {
		c := vl[x.i].Combo
		s.card[c.Hi], s.card[c.Lo] = 0, 0
		s.lessCard[c.Hi], s.lessCard[c.Lo] = 0, 0
		s.byIdx[c.Index()] = 0
	}
}

// tuples: multiway, every deal of one combo per player on this runout.
func (j *job) tuples(vals [][]valued, accs []*acc) {
	n := len(vals)
	pick := make([]int32, n)
	pv := make([]uint32, n)
	var rec func(p int, used uint64, w float64)
	rec = func(p int, used uint64, w float64) {
		if p == n {
			best, k := uint32(0), 0
			for q := 0; q < n; q++ {
				switch {
				case pv[q] > best:
					best, k = pv[q], 1
				case pv[q] == best:
					k++
				}
			}
			for q := 0; q < n; q++ {
				a, i := accs[q], pick[q]
				a.den[i] += w
				if pv[q] == best {
					a.share[i] += w / float64(k)
					if k == 1 {
						a.win[i] += w
					} else {
						a.tie[i] += w
					}
				}
			}
			return
		}
		l := j.lists[p]
		for _, x := range vals[p] {
			wc := l[x.i]
			m := wc.Combo.Mask()
			if m&used != 0 {
				continue
			}
			pick[p], pv[p] = x.i, x.v
			rec(p+1, used|m, w*wc.Weight)
		}
	}
	rec(0, 0, 1)
}

/* ----------------------------------------------------------- Monte Carlo */

type sampler struct {
	cum   []float64
	total float64
}

func newSampler(l []WeightedCombo) sampler {
	s := sampler{cum: make([]float64, len(l))}
	for i, wc := range l {
		s.total += wc.Weight
		s.cum[i] = s.total
	}
	return s
}

func (s *sampler) draw(r *rand.Rand) int {
	u := r.Float64() * s.total
	i, _ := slices.BinarySearch(s.cum, u)
	if i >= len(s.cum) {
		i = len(s.cum) - 1
	}
	for s.cum[i] <= u && i < len(s.cum)-1 { // skip zero-width entries
		i++
	}
	return i
}

func (j *job) monteCarlo(ctx context.Context, o Options) ([]*acc, []float64, int64, error) {
	n := len(j.lists)
	samplers := make([]sampler, n)
	for p, l := range j.lists {
		samplers[p] = newSampler(l)
	}
	seed := o.Seed
	if seed == 0 {
		seed = rand.Uint64()
	}
	deadline := time.Now().Add(o.MaxDuration)

	var mu sync.Mutex
	var total int64
	var tries int64
	sum := make([]float64, n)
	sq := make([]float64, n)
	stop := false
	var noDeal bool

	const batch = 4096
	parts := make([][]*acc, o.Workers)
	var wg sync.WaitGroup
	for w := 0; w < o.Workers; w++ {
		parts[w] = newAccs(j)
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			r := rand.New(rand.NewPCG(seed, uint64(w)+1))
			accs := parts[w]
			base := HandOf(j.board...)
			pick := make([]int, n)
			pv := make([]uint32, n)
			bs := make([]float64, n)
			bq := make([]float64, n)
			for {
				var got, tried int64
				clear(bs)
				clear(bq)
				for got < batch {
					tried++
					if got == 0 && tried > 2_000_000 {
						break // the ranges (almost) never fit together
					}
					var used uint64
					ok := true
					for p := 0; p < n; p++ {
						i := samplers[p].draw(r)
						m := j.lists[p][i].Combo.Mask()
						if m&used != 0 {
							ok = false
							break
						}
						used |= m
						pick[p] = i
					}
					if !ok {
						continue
					}
					h := base
					used |= j.out
					for k := 0; k < j.need; k++ {
						for {
							c := j.deck[r.IntN(len(j.deck))]
							if used&(1<<c) == 0 {
								used |= 1 << c
								h.Add(c)
								break
							}
						}
					}
					best, cnt := uint32(0), 0
					for p := 0; p < n; p++ {
						c := j.lists[p][pick[p]].Combo
						hh := h
						hh.Add(c.Hi)
						hh.Add(c.Lo)
						v := Eval(hh)
						pv[p] = v
						switch {
						case v > best:
							best, cnt = v, 1
						case v == best:
							cnt++
						}
					}
					for p := 0; p < n; p++ {
						a, i := accs[p], pick[p]
						a.den[i]++
						var sh float64
						if pv[p] == best {
							sh = 1 / float64(cnt)
							a.share[i] += sh
							if cnt == 1 {
								a.win[i]++
							} else {
								a.tie[i]++
							}
						}
						bs[p] += sh
						bq[p] += sh * sh
					}
					got++
				}
				mu.Lock()
				total += got
				tries += tried
				for p := 0; p < n; p++ {
					sum[p] += bs[p]
					sq[p] += bq[p]
				}
				if got == 0 {
					noDeal = true
					stop = true
				}
				if !stop {
					if total >= o.MaxSamples || time.Now().After(deadline) || ctx.Err() != nil {
						stop = true
					} else if total >= 20000 {
						worst := 0.0
						for p := 0; p < n; p++ {
							worst = max(worst, stdErr(sum[p], sq[p], total))
						}
						stop = worst <= o.TargetStdErr
					}
				}
				done := stop
				mu.Unlock()
				if done {
					return
				}
			}
		}(w)
	}
	wg.Wait()
	if err := ctx.Err(); err != nil {
		return nil, nil, 0, err
	}
	if noDeal || total == 0 {
		return nil, nil, 0, ErrNoDeal
	}
	se := make([]float64, n)
	for p := range se {
		se[p] = stdErr(sum[p], sq[p], total)
	}
	return merge(parts), se, total, nil
}

func stdErr(sum, sq float64, n int64) float64 {
	if n < 2 {
		return math.Inf(1)
	}
	m := sum / float64(n)
	v := sq/float64(n) - m*m
	if v < 0 {
		v = 0
	}
	return math.Sqrt(v / float64(n))
}
