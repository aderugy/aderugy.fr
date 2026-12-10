package jsonsafe

import (
	"math"
	"testing"
)

type inner struct {
	X   float64             `json:"x"`
	P   *float64            `json:"p"`
	M   map[string]*float64 `json:"m"`
	Arr [2]float64          `json:"arr"`
}

type answer struct {
	A   float64   `json:"a"`
	In  inner     `json:"in"`
	Ptr *inner    `json:"ptr"`
	Any any       `json:"any"`
	S   []float64 `json:"s"`
	ok  float64
}

func TestMarshal(t *testing.T) {
	nan, inf, one := math.NaN(), math.Inf(1), 1.0
	v := answer{
		A:   nan,
		In:  inner{X: inf, P: &nan, M: map[string]*float64{"OOP": &nan, "IP": &one}, Arr: [2]float64{nan, 2}},
		Ptr: &inner{X: nan},
		Any: map[string]any{"k": nan, "l": []any{inf, 3.0}},
		S:   []float64{1, nan},
	}
	b, err := Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	want := `{"a":0,"in":{"x":0,"p":null,"m":{"IP":1,"OOP":null},"arr":[0,2]},"ptr":{"x":0,"p":null,"m":null,"arr":[0,0]},"any":{"k":null,"l":[null,3]},"s":[1,0]}`
	if string(b) != want {
		t.Fatalf("got  %s\nwant %s", b, want)
	}
	if b, err := Marshal(map[string]float64{"a": 1}); err != nil || string(b) != `{"a":1}` {
		t.Fatalf("plain: %s %v", b, err)
	}
	if b, err := Marshal([]int(nil)); err != nil || string(b) != "[]" {
		t.Fatalf("nil slice: %s %v", b, err)
	}
	if b, err := Marshal(map[string]int(nil)); err != nil || string(b) != "{}" {
		t.Fatalf("nil map: %s %v", b, err)
	}
	if b, err := Marshal(nil); err != nil || string(b) != "null" {
		t.Fatalf("nil: %s %v", b, err)
	}
}
