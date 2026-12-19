// Package equity computes all-in equities at hold'em: one hand or range against
// one or more ranges, on any board (preflop to river), with dead cards. It is the
// engine for the window's range analysis (a Flopzilla-like page) and owes nothing
// to PioSOLVER: pure Go, no I/O.
//
// Two methods, picked by Calculate's "auto" mode:
//
//   - exact: every runout × every pair (heads-up) or tuple (multiway) of
//     combos. Heads-up it costs O(runouts × combos × log combos) — one
//     evaluation per combo per runout and a sweep over the opponent sorted by
//     strength with card-removal by inclusion–exclusion — so any heads-up spot
//     on the flop or later is exact in a fraction of a second. Multiway the
//     tuples are enumerated per runout, so it is exact only while they are few
//     (hand vs hand vs range, small ranges).
//   - Monte Carlo: combos drawn by weight (rejected when they collide), the board
//     completed at random, until the standard error is under the target or time
//     runs out. Used preflop between wide ranges and for multiway ranges.
package equity

import (
	"fmt"
	"strings"
)

// A card is rank*4 + suit: rank 0 (deuce) … 12 (ace), suit c d h s.
type Card uint8

const (
	ranks = "23456789TJQKA"
	suits = "cdhs"
)

func (c Card) Rank() int { return int(c) >> 2 }
func (c Card) Suit() int { return int(c) & 3 }
func (c Card) String() string {
	return string(ranks[c.Rank()]) + string(suits[c.Suit()])
}

func rankOf(b byte) int { return strings.IndexByte(ranks, upper(b)) }
func suitOf(b byte) int { return strings.IndexByte(suits, lower(b)) }

func upper(b byte) byte {
	if b >= 'a' && b <= 'z' {
		return b - 32
	}
	return b
}

func lower(b byte) byte {
	if b >= 'A' && b <= 'Z' {
		return b + 32
	}
	return b
}

// ParseCard reads "Ah", "td", "Tc".
func ParseCard(s string) (Card, error) {
	if len(s) != 2 {
		return 0, fmt.Errorf("%q is not a card", s)
	}
	r, su := rankOf(s[0]), suitOf(s[1])
	if r < 0 || su < 0 {
		return 0, fmt.Errorf("%q is not a card", s)
	}
	return Card(r*4 + su), nil
}

// ParseCards reads a run of cards, with or without separators: "Ks7d2c",
// "Ks 7d 2c", "Ks,7d,2c". Duplicates are an error.
func ParseCards(s string) ([]Card, error) {
	s = strings.NewReplacer(" ", "", ",", "", "-", "", "\t", "").Replace(strings.TrimSpace(s))
	if len(s)%2 != 0 {
		return nil, fmt.Errorf("%q is not a list of cards", s)
	}
	var out []Card
	var seen uint64
	for i := 0; i < len(s); i += 2 {
		c, err := ParseCard(s[i : i+2])
		if err != nil {
			return nil, err
		}
		if seen&(1<<c) != 0 {
			return nil, fmt.Errorf("%s is there twice", c)
		}
		seen |= 1 << c
		out = append(out, c)
	}
	return out, nil
}

func maskOf(cards []Card) uint64 {
	var m uint64
	for _, c := range cards {
		m |= 1 << c
	}
	return m
}

// Combo is two distinct cards, Hi above Lo (by rank, then suit).
type Combo struct{ Hi, Lo Card }

// NewCombo orders the two cards.
func NewCombo(a, b Card) Combo {
	if b > a {
		a, b = b, a
	}
	return Combo{a, b}
}

func (c Combo) Mask() uint64   { return 1<<c.Hi | 1<<c.Lo }
func (c Combo) String() string { return c.Hi.String() + c.Lo.String() }

// Index is the combo's place among the 1326, 0 … 1325.
func (c Combo) Index() int { return int(c.Hi)*(int(c.Hi)-1)/2 + int(c.Lo) }

// Hand is the combo's hand class: "AA", "AKs", "AKo".
func (c Combo) Hand() string {
	h, l := c.Hi.Rank(), c.Lo.Rank()
	s := string(ranks[h]) + string(ranks[l])
	switch {
	case h == l:
		return s
	case c.Hi.Suit() == c.Lo.Suit():
		return s + "s"
	default:
		return s + "o"
	}
}

// AllCombos lists the 1326 combos in Index order.
var AllCombos = func() []Combo {
	out := make([]Combo, 0, 1326)
	for hi := Card(1); hi < 52; hi++ {
		for lo := Card(0); lo < hi; lo++ {
			out = append(out, Combo{hi, lo})
		}
	}
	return out
}()
