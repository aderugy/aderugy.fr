package equity

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

// Range is a weight in [0, 1] per combo, by Combo.Index.
type Range [1326]float64

// Weighted lists the combos with a weight above zero that avoid the cards in
// dead, in Index order.
func (r *Range) Weighted(dead uint64) []WeightedCombo {
	var out []WeightedCombo
	for i, w := range r {
		if w > 0 && AllCombos[i].Mask()&dead == 0 {
			out = append(out, WeightedCombo{AllCombos[i], w})
		}
	}
	return out
}

// WeightedCombo is one combo of a range and its weight.
type WeightedCombo struct {
	Combo  Combo
	Weight float64
}

var (
	openTag  = regexp.MustCompile(`^\[(\d+(?:\.\d+)?)%?\]$`)
	closeTag = regexp.MustCompile(`^\[/\s*\d*(?:\.\d+)?%?\]$`)
	tokenRe  = regexp.MustCompile(`\[[^\]]*\]|[^,\s\[\]]+`)
)

// ParseRange reads a range as PioSOLVER, Flopzilla or Equilab write it:
//
//	AA, AKs, AKo, AK, AhKh          hands, a hand of either shape, one combo
//	QQ+, A5s+, KTo+, KT+            and above (pairs up to AA, kickers up to below the top card)
//	99-66, A9s-A6s, KQo-K9o         spans
//	AKs:0.5                         Pio weight, 0–1
//	[50]AKs,QQ[/50], [50%]…[/50%]   Flopzilla weight, in percent
//	random, any, 100%               every combo
//
// Later entries replace earlier ones for the same combo. Weights above 1 count as 1.
func ParseRange(text string) (*Range, error) {
	var r Range
	group := 1.0
	var bad []string
	for _, raw := range tokenRe.FindAllString(text, -1) {
		if closeTag.MatchString(raw) {
			group = 1
			continue
		}
		if m := openTag.FindStringSubmatch(raw); m != nil {
			v, _ := strconv.ParseFloat(m[1], 64)
			group = v / 100
			continue
		}
		if strings.HasPrefix(raw, "[") {
			bad = append(bad, raw)
			continue
		}
		tok, w := raw, group
		if i := strings.LastIndexByte(raw, ':'); i > 0 {
			v, err := strconv.ParseFloat(raw[i+1:], 64)
			if err != nil || v < 0 {
				bad = append(bad, raw)
				continue
			}
			tok, w = raw[:i], v
		}
		w = min(w, 1)
		combos, ok := expandToken(tok)
		if !ok {
			bad = append(bad, raw)
			continue
		}
		for _, c := range combos {
			r[c.Index()] = w
		}
	}
	if len(bad) > 0 {
		return nil, fmt.Errorf("can't read %s", strings.Join(bad, ", "))
	}
	return &r, nil
}

// shape: 0 either, 's' suited, 'o' offsuit (pairs ignore it).
func handCombos(hi, lo int, shape byte) []Combo {
	var out []Combo
	for s1 := 0; s1 < 4; s1++ {
		for s2 := 0; s2 < 4; s2++ {
			a, b := Card(hi*4+s1), Card(lo*4+s2)
			if hi == lo {
				if s2 <= s1 {
					continue
				}
			} else if (shape == 's' && s1 != s2) || (shape == 'o' && s1 == s2) {
				continue
			}
			out = append(out, NewCombo(a, b))
		}
	}
	return out
}

type handSpec struct {
	hi, lo int
	shape  byte
}

func readHand(s string) (handSpec, bool) {
	if len(s) < 2 || len(s) > 3 {
		return handSpec{}, false
	}
	a, b := rankOf(s[0]), rankOf(s[1])
	if a < 0 || b < 0 {
		return handSpec{}, false
	}
	if b > a {
		a, b = b, a
	}
	var shape byte
	if len(s) == 3 {
		shape = lower(s[2])
		if (shape != 's' && shape != 'o') || a == b {
			return handSpec{}, false
		}
	}
	return handSpec{a, b, shape}, true
}

func expandToken(tok string) ([]Combo, bool) {
	switch strings.ToLower(tok) {
	case "random", "any", "100%", "all":
		return AllCombos, true
	}
	if len(tok) == 4 && suitOf(tok[1]) >= 0 && suitOf(tok[3]) >= 0 {
		a, err1 := ParseCard(tok[:2])
		b, err2 := ParseCard(tok[2:])
		if err1 != nil || err2 != nil || a == b {
			return nil, false
		}
		return []Combo{NewCombo(a, b)}, true
	}
	if strings.HasSuffix(tok, "+") {
		h, ok := readHand(tok[:len(tok)-1])
		if !ok {
			return nil, false
		}
		var out []Combo
		if h.hi == h.lo {
			for r := h.lo; r <= 12; r++ {
				out = append(out, handCombos(r, r, 0)...)
			}
		} else {
			for k := h.lo; k < h.hi; k++ {
				out = append(out, handCombos(h.hi, k, h.shape)...)
			}
		}
		return out, true
	}
	if i := strings.IndexByte(tok, '-'); i > 0 {
		a, ok1 := readHand(tok[:i])
		b, ok2 := readHand(tok[i+1:])
		if !ok1 || !ok2 || a.shape != b.shape {
			return nil, false
		}
		var out []Combo
		switch {
		case a.hi == a.lo && b.hi == b.lo:
			lo, hi := min(a.hi, b.hi), max(a.hi, b.hi)
			for r := lo; r <= hi; r++ {
				out = append(out, handCombos(r, r, 0)...)
			}
		case a.hi == b.hi && a.hi != a.lo && b.hi != b.lo:
			lo, hi := min(a.lo, b.lo), max(a.lo, b.lo)
			for k := lo; k <= hi; k++ {
				out = append(out, handCombos(a.hi, k, a.shape)...)
			}
		default:
			return nil, false
		}
		return out, true
	}
	h, ok := readHand(tok)
	if !ok {
		return nil, false
	}
	return handCombos(h.hi, h.lo, h.shape), true
}
