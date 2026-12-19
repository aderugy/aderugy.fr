package bridge

import "testing"

func TestAppEquity(t *testing.T) {
	a := newWindowApp(t)
	code, body := appDo(t, a, "POST", "/app/equity", `{"players":["AhKh","QQ+,[50]JJ[/50]","random"],"board":"Ks7d2c","detail":true}`)
	if code != 200 {
		t.Fatalf("%d %v", code, body)
	}
	players := body["players"].([]any)
	if len(players) != 3 || body["method"] == nil {
		t.Fatalf("%v", body)
	}
	var sum float64
	for _, p := range players {
		sum += p.(map[string]any)["equity"].(float64)
	}
	if sum < 0.999 || sum > 1.001 {
		t.Fatalf("equities add up to %v", sum)
	}
	if d := players[1].(map[string]any)["combosDetail"].([]any); len(d) == 0 {
		t.Fatal("no combo detail")
	}

	for _, bad := range []struct {
		body string
		code int
	}{
		{`{"players":["AhKh"]}`, 422},
		{`{"players":["AhKh","QX"]}`, 422},
		{`{"players":["AhKh","QQ"],"board":"KsKs"}`, 422},
		{`{"players":["AhAs","AhAd"]}`, 422},
		{`nope`, 400},
	} {
		if code, body := appDo(t, a, "POST", "/app/equity", bad.body); code != bad.code {
			t.Errorf("%s: %d %v", bad.body, code, body)
		}
	}
}
