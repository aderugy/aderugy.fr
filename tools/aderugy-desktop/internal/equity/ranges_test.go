package equity

import "testing"

func count(r *Range) (n int, w float64) {
	for _, x := range r {
		if x > 0 {
			n++
			w += x
		}
	}
	return
}

func TestParseRange(t *testing.T) {
	cases := []struct {
		in string
		n  int
		w  float64
	}{
		{"AA", 6, 6},
		{"AKs", 4, 4},
		{"AKo", 12, 12},
		{"AK", 16, 16},
		{"AhKh", 1, 1},
		{"khAh", 1, 1},
		{"QQ+", 18, 18},
		{"A5s+", 36, 36},
		{"KTo+", 36, 36},
		{"99-66", 24, 24},
		{"66-99", 24, 24},
		{"A9s-A6s", 16, 16},
		{"AKs:0.5", 4, 2},
		{"[50]AA,KK[/50],QQ", 18, 12},
		{"[50%]AA[/50%]", 6, 3},
		{"[50.0000]AA[/50.0000]", 6, 3},
		{"AA,AA:0.25", 6, 1.5},
		{"random", 1326, 1326},
		{"AA KK\nQQ", 18, 18},
	}
	for _, c := range cases {
		r, err := ParseRange(c.in)
		if err != nil {
			t.Errorf("%q: %v", c.in, err)
			continue
		}
		if n, w := count(r); n != c.n || w != c.w {
			t.Errorf("%q: %d combos, weight %v; want %d, %v", c.in, n, w, c.n, c.w)
		}
	}
	for _, bad := range []string{"AX", "AKx", "AAs", "AhAh", "99-AKs", "AK:x", "[x]AA"} {
		if _, err := ParseRange(bad); err == nil {
			t.Errorf("%q: no error", bad)
		}
	}
}

func TestComboIndex(t *testing.T) {
	for i, c := range AllCombos {
		if c.Index() != i {
			t.Fatalf("%s: index %d, want %d", c, c.Index(), i)
		}
	}
}
