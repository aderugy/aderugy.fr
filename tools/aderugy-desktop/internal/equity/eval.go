package equity

import "math/bits"

// Hand values: higher wins, equal ties. Category in bits 20+, the ranks that
// break ties below it, four bits each.
const (
	HighCard = iota
	OnePair
	TwoPair
	Trips
	Straight
	Flush
	FullHouse
	Quads
	StraightFlush
)

const catShift = 20

// Category of a value from Eval.
func Category(v uint32) int { return int(v >> catShift) }

// CategoryNames, indexed by Category.
var CategoryNames = [...]string{"High card", "Pair", "Two pair", "Trips", "Straight", "Flush", "Full house", "Quads", "Straight flush"}

var (
	straightTop [8192]int8   // highest straight in a rank mask (3 = the wheel), or -1
	top5        [8192]uint32 // the five highest ranks of a mask, packed 4 bits each
)

func init() {
	for m := 0; m < 8192; m++ {
		top := int8(-1)
		for hi := 12; hi >= 4 && top < 0; hi-- {
			if (m>>(hi-4))&31 == 31 {
				top = int8(hi)
			}
		}
		if top < 0 && m&0b1000000001111 == 0b1000000001111 {
			top = 3
		}
		straightTop[m] = top
		var v uint32
		k := 0
		for r := 12; r >= 0 && k < 5; r-- {
			if m&(1<<r) != 0 {
				v = v<<4 | uint32(r)
				k++
			}
		}
		top5[m] = v << (4 * (5 - k))
	}
}

func topN(m uint16, n int) uint32 { return top5[m] >> (4 * (5 - n)) }
func high(m uint16) uint32        { return uint32(bits.Len16(m) - 1) }

// Hand is up to seven cards as four 13-bit rank masks, one per suit.
type Hand [4]uint16

func (h *Hand) Add(c Card) { h[c&3] |= 1 << (c >> 2) }

// HandOf the cards.
func HandOf(cards ...Card) Hand {
	var h Hand
	for _, c := range cards {
		h.Add(c)
	}
	return h
}

// Eval values the best five of five to seven cards.
func Eval(h Hand) uint32 {
	s0, s1, s2, s3 := h[0], h[1], h[2], h[3]
	// With seven cards at most, a flush rules out quads and full houses.
	for _, f := range [4]uint16{s0, s1, s2, s3} {
		if bits.OnesCount16(f) >= 5 {
			if t := straightTop[f]; t >= 0 {
				return StraightFlush<<catShift | uint32(t)<<16
			}
			return Flush<<catShift | topN(f, 5)
		}
	}
	all := s0 | s1 | s2 | s3
	quads := s0 & s1 & s2 & s3
	if quads != 0 {
		q := high(quads)
		return Quads<<catShift | q<<16 | topN(all&^(1<<q), 1)<<12
	}
	three := (s0 & s1 & s2) | (s0 & s1 & s3) | (s0 & s2 & s3) | (s1 & s2 & s3)
	two := (s0 & s1) | (s0 & s2) | (s0 & s3) | (s1 & s2) | (s1 & s3) | (s2 & s3)
	if three != 0 {
		t := high(three)
		if rest := two &^ (1 << t); rest != 0 {
			return FullHouse<<catShift | t<<16 | high(rest)<<12
		}
	}
	if t := straightTop[all]; t >= 0 {
		return Straight<<catShift | uint32(t)<<16
	}
	if three != 0 {
		t := high(three)
		return Trips<<catShift | t<<16 | topN(all&^(1<<t), 2)<<8
	}
	if two != 0 {
		p1 := high(two)
		rest := two &^ (1 << p1)
		if rest != 0 {
			p2 := high(rest)
			return TwoPair<<catShift | p1<<16 | p2<<12 | topN(all&^(1<<p1|1<<p2), 1)<<8
		}
		return OnePair<<catShift | p1<<16 | topN(all&^(1<<p1), 3)<<4
	}
	return HighCard<<catShift | topN(all, 5)
}
