// Package solve describes a PioSOLVER solve to run: the spot (board, ranges,
// pot, stack), the betting tree (generated here as add_line lines) and the
// stopping rule. It has no solver in it: internal/bridge runs the job.
package solve

import (
	"fmt"
	"strconv"
	"strings"
)

const ranks = "23456789TJQKA"
const suits = "cdhs"

// Card is a card like "As".
type Card struct{ Rank, Suit int }

func (c Card) String() string { return string([]byte{ranks[c.Rank], suits[c.Suit]}) }

func parseCard(s string) (Card, bool) {
	if len(s) != 2 {
		return Card{}, false
	}
	r := strings.IndexByte(ranks, strings.ToUpper(s[:1])[0])
	su := strings.IndexByte(suits, strings.ToLower(s[1:])[0])
	if r < 0 || su < 0 {
		return Card{}, false
	}
	return Card{r, su}, true
}

// ParseBoard reads "As7s2h4c" or "As 7s 2h 4c": 3 to 5 distinct cards.
func ParseBoard(s string) ([]Card, error) {
	s = strings.NewReplacer(" ", "", ",", "").Replace(s)
	if len(s)%2 != 0 || len(s) < 6 || len(s) > 10 {
		return nil, fmt.Errorf("board %q: 3 to 5 cards, like As7s2h4c", s)
	}
	var out []Card
	seen := map[Card]bool{}
	for i := 0; i < len(s); i += 2 {
		c, ok := parseCard(s[i : i+2])
		if !ok {
			return nil, fmt.Errorf("board: %q is not a card", s[i:i+2])
		}
		if seen[c] {
			return nil, fmt.Errorf("board: %s twice", c)
		}
		seen[c] = true
		out = append(out, c)
	}
	return out, nil
}

// Combo is two cards, highest first (rank, then suit c<d<h<s), the way
// PioSOLVER writes them in show_hand_order: "AsKh", "2d2c".
type Combo [2]Card

func makeCombo(a, b Card) Combo {
	if b.Rank > a.Rank || (b.Rank == a.Rank && b.Suit > a.Suit) {
		a, b = b, a
	}
	return Combo{a, b}
}

func (c Combo) String() string { return c[0].String() + c[1].String() }

// Range maps combos to weights (0–1).
type Range map[Combo]float64

// Combos counts the weight, combos sharing a card with the board excluded.
func (r Range) Combos(board []Card) float64 {
	n := 0.0
	for c, w := range r {
		if !blocked(c, board) {
			n += w
		}
	}
	return n
}

func blocked(c Combo, board []Card) bool {
	for _, b := range board {
		if c[0] == b || c[1] == b {
			return true
		}
	}
	return false
}

// Vector: the 1326 weights in the solver's hand order, board combos at 0.
func (r Range) Vector(order []string, board []Card) ([]float64, error) {
	index := make(map[string]int, len(order))
	for i, h := range order {
		index[h] = i
	}
	v := make([]float64, len(order))
	for c, w := range r {
		if blocked(c, board) || w == 0 {
			continue
		}
		i, ok := index[c.String()]
		if !ok {
			return nil, fmt.Errorf("combo %s is not in the solver's hand order", c)
		}
		v[i] = w
	}
	return v, nil
}

// ParseRange reads PioSOLVER / Flopzilla style ranges: comma-separated
// tokens, each with an optional ":weight" (0–1). Tokens: "AA", "AKs", "AKo",
// "AK" (both), "AsKh" (one combo), "99-66", "A9s-A2s", "KTo-K7o", "TT+",
// "A9s+", "KTo+". A later token overrides an earlier one for the same combos.
func ParseRange(s string) (Range, error) {
	r := Range{}
	for _, tok := range strings.Split(s, ",") {
		tok = strings.TrimSpace(tok)
		if tok == "" {
			continue
		}
		w := 1.0
		if i := strings.LastIndexByte(tok, ':'); i >= 0 {
			f, err := strconv.ParseFloat(strings.TrimSpace(tok[i+1:]), 64)
			if err != nil || f < 0 || f > 1 {
				return nil, fmt.Errorf("range: weight in %q must be between 0 and 1", tok)
			}
			w, tok = f, strings.TrimSpace(tok[:i])
		}
		combos, err := expand(tok)
		if err != nil {
			return nil, err
		}
		for _, c := range combos {
			r[c] = w
		}
	}
	if len(r) == 0 {
		return nil, fmt.Errorf("range is empty")
	}
	return r, nil
}

// class is "AA", "AKs", "AKo" or "AK" (suitedness "" = both).
type class struct {
	hi, lo int
	suited string // "s", "o", ""
}

func parseClass(t string) (class, bool) {
	if len(t) < 2 || len(t) > 3 {
		return class{}, false
	}
	hi := strings.IndexByte(ranks, strings.ToUpper(t[:1])[0])
	lo := strings.IndexByte(ranks, strings.ToUpper(t[1:2])[0])
	if hi < 0 || lo < 0 {
		return class{}, false
	}
	if lo > hi {
		hi, lo = lo, hi
	}
	c := class{hi: hi, lo: lo}
	if len(t) == 3 {
		c.suited = strings.ToLower(t[2:])
		if c.suited != "s" && c.suited != "o" {
			return class{}, false
		}
	}
	if hi == lo && c.suited != "" {
		return class{}, false
	}
	return c, true
}

func (c class) combos() []Combo {
	var out []Combo
	for s1 := 0; s1 < 4; s1++ {
		for s2 := 0; s2 < 4; s2++ {
			if c.hi == c.lo {
				if s2 <= s1 {
					continue
				}
			} else {
				if c.suited == "s" && s1 != s2 || c.suited == "o" && s1 == s2 {
					continue
				}
			}
			out = append(out, makeCombo(Card{c.hi, s1}, Card{c.lo, s2}))
		}
	}
	return out
}

func expand(tok string) ([]Combo, error) {
	bad := fmt.Errorf("range: %q is not a hand, a combo or a hand range", tok)
	// One combo: "AsKh".
	if len(tok) == 4 {
		a, ok1 := parseCard(tok[:2])
		b, ok2 := parseCard(tok[2:])
		if ok1 && ok2 {
			if a == b {
				return nil, bad
			}
			return []Combo{makeCombo(a, b)}, nil
		}
	}
	var classes []class
	switch {
	case strings.HasSuffix(tok, "+"):
		c, ok := parseClass(strings.TrimSuffix(tok, "+"))
		if !ok {
			return nil, bad
		}
		if c.hi == c.lo { // TT+ = TT … AA
			for r := c.hi; r < len(ranks); r++ {
				classes = append(classes, class{hi: r, lo: r})
			}
		} else { // A9s+ = A9s … AKs
			for lo := c.lo; lo < c.hi; lo++ {
				classes = append(classes, class{hi: c.hi, lo: lo, suited: c.suited})
			}
		}
	case strings.Contains(tok, "-"):
		parts := strings.SplitN(tok, "-", 2)
		a, ok1 := parseClass(parts[0])
		b, ok2 := parseClass(parts[1])
		if !ok1 || !ok2 || a.suited != b.suited {
			return nil, bad
		}
		switch {
		case a.hi == a.lo && b.hi == b.lo: // 99-66
			lo, hi := min(a.hi, b.hi), max(a.hi, b.hi)
			for r := lo; r <= hi; r++ {
				classes = append(classes, class{hi: r, lo: r})
			}
		case a.hi == b.hi && a.hi != a.lo && b.hi != b.lo: // A9s-A2s
			lo, hi := min(a.lo, b.lo), max(a.lo, b.lo)
			for k := lo; k <= hi; k++ {
				classes = append(classes, class{hi: a.hi, lo: k, suited: a.suited})
			}
		default:
			return nil, bad
		}
	default:
		c, ok := parseClass(tok)
		if !ok {
			return nil, bad
		}
		classes = append(classes, c)
	}
	var out []Combo
	for _, c := range classes {
		out = append(out, c.combos()...)
	}
	return out, nil
}
