package equity

import (
	"math/rand/v2"
	"slices"
	"testing"
)

// ref5 values five cards the slow, obvious way: category, then ranks by
// (count, rank) descending.
func ref5(cs []Card) []int {
	cnt := map[int]int{}
	flush := true
	for _, c := range cs {
		cnt[c.Rank()]++
		if c.Suit() != cs[0].Suit() {
			flush = false
		}
	}
	var rs []int
	for r := range cnt {
		rs = append(rs, r)
	}
	slices.SortFunc(rs, func(a, b int) int {
		if cnt[a] != cnt[b] {
			return cnt[b] - cnt[a]
		}
		return b - a
	})
	straight, top := false, 0
	if len(rs) == 5 {
		if rs[0]-rs[4] == 4 {
			straight, top = true, rs[0]
		} else if rs[0] == 12 && rs[1] == 3 {
			straight, top = true, 3
		}
	}
	var cat int
	switch {
	case straight && flush:
		cat = StraightFlush
	case cnt[rs[0]] == 4:
		cat = Quads
	case cnt[rs[0]] == 3 && cnt[rs[1]] == 2:
		cat = FullHouse
	case flush:
		cat = Flush
	case straight:
		cat = Straight
	case cnt[rs[0]] == 3:
		cat = Trips
	case cnt[rs[0]] == 2 && cnt[rs[1]] == 2:
		cat = TwoPair
	case cnt[rs[0]] == 2:
		cat = OnePair
	}
	if straight {
		return []int{cat, top}
	}
	return append([]int{cat}, rs...)
}

func refBest(cs []Card) []int {
	var best []int
	n := len(cs)
	idx := []int{0, 1, 2, 3, 4}
	var five [5]Card
	var walk func(from, d int)
	walk = func(from, d int) {
		if d == 5 {
			for k, i := range idx {
				five[k] = cs[i]
			}
			if v := ref5(five[:]); best == nil || slices.Compare(v, best) > 0 {
				best = v
			}
			return
		}
		for i := from; i < n; i++ {
			idx[d] = i
			walk(i+1, d+1)
		}
	}
	walk(0, 0)
	return best
}

func sign(x int) int {
	switch {
	case x < 0:
		return -1
	case x > 0:
		return 1
	}
	return 0
}

func TestEvalFiveCardCounts(t *testing.T) {
	var counts [9]int
	distinct := map[uint32]bool{}
	var cs [5]Card
	for a := Card(0); a < 52; a++ {
		for b := a + 1; b < 52; b++ {
			for c := b + 1; c < 52; c++ {
				for d := c + 1; d < 52; d++ {
					for e := d + 1; e < 52; e++ {
						cs = [5]Card{a, b, c, d, e}
						v := Eval(HandOf(cs[:]...))
						counts[Category(v)]++
						distinct[v] = true
					}
				}
			}
		}
	}
	want := [9]int{1302540, 1098240, 123552, 54912, 10200, 5108, 3744, 624, 40}
	if counts != want {
		t.Fatalf("categories %v, want %v", counts, want)
	}
	if len(distinct) != 7462 {
		t.Fatalf("%d distinct values, want 7462", len(distinct))
	}
}

func TestEvalMatchesReference(t *testing.T) {
	r := rand.New(rand.NewPCG(1, 2))
	deal := func(n int) []Card {
		p := r.Perm(52)[:n]
		out := make([]Card, n)
		for i, x := range p {
			out[i] = Card(x)
		}
		return out
	}
	for i := 0; i < 20000; i++ {
		n1, n2 := 5+r.IntN(3), 5+r.IntN(3)
		a, b := deal(n1), deal(n2)
		got := sign(int(Eval(HandOf(a...))) - int(Eval(HandOf(b...))))
		want := sign(slices.Compare(refBest(a), refBest(b)))
		if got != want {
			t.Fatalf("%v vs %v: got %d, want %d (%v / %v)", a, b, got, want, refBest(a), refBest(b))
		}
	}
}

func BenchmarkEval7(b *testing.B) {
	r := rand.New(rand.NewPCG(1, 2))
	hands := make([]Hand, 1024)
	for i := range hands {
		for _, x := range r.Perm(52)[:7] {
			hands[i].Add(Card(x))
		}
	}
	b.ResetTimer()
	var s uint32
	for i := 0; i < b.N; i++ {
		s += Eval(hands[i&1023])
	}
	_ = s
}
