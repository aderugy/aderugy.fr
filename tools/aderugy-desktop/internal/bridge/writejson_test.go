package bridge

import (
	"math"
	"net/http/httptest"
	"testing"
)

// A NaN in an answer must not turn into a 200 with an empty body: it is sent
// as null.
func TestWriteJSONNaN(t *testing.T) {
	rec := httptest.NewRecorder()
	nan, one := math.NaN(), 1.0
	writeJSON(rec, 200, map[string]*float64{"OOP": &nan, "IP": &one})
	if rec.Code != 200 || rec.Body.String() != "{\"IP\":1,\"OOP\":null}\n" {
		t.Fatalf("%d %q", rec.Code, rec.Body.String())
	}
}
