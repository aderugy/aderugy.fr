package bridge

import (
	"encoding/json"
	"math"
	"net/http/httptest"
	"testing"
)

// A NaN in an answer must not turn into a 200 with an empty body.
func TestWriteJSONUnencodable(t *testing.T) {
	rec := httptest.NewRecorder()
	nan := math.NaN()
	writeJSON(rec, 200, map[string]*float64{"OOP": &nan})
	if rec.Code != 500 {
		t.Fatalf("status %d, want 500", rec.Code)
	}
	var body map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || body["error"] != "encode" {
		t.Fatalf("body %q (%v)", rec.Body.String(), err)
	}
}
