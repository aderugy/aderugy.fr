package account

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

// A fake Supabase Auth + PostgREST: checks the PKCE pair, hands out tokens
// that expire at once (so every Rest call refreshes), serves one table.
func fakeSupabase(t *testing.T) (*httptest.Server, *string, *atomic.Int32) {
	t.Helper()
	challenge := new(string)
	refreshes := new(atomic.Int32)
	mux := http.NewServeMux()
	tokens := func(w http.ResponseWriter, access string) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"access_token": access, "refresh_token": "r-" + access, "expires_in": 0,
			"user": map[string]string{"id": "u1", "email": "arthur@example.com"},
		})
	}
	mux.HandleFunc("POST /auth/v1/token", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("apikey") != "key" {
			http.Error(w, `{"msg":"no apikey"}`, 401)
			return
		}
		var body map[string]string
		_ = json.NewDecoder(r.Body).Decode(&body)
		switch r.URL.Query().Get("grant_type") {
		case "pkce":
			sum := sha256.Sum256([]byte(body["code_verifier"]))
			if body["auth_code"] != "good" || base64.RawURLEncoding.EncodeToString(sum[:]) != *challenge {
				w.WriteHeader(400)
				_, _ = w.Write([]byte(`{"error_description":"invalid flow state"}`))
				return
			}
			tokens(w, "a1")
		case "refresh_token":
			if !strings.HasPrefix(body["refresh_token"], "r-") {
				w.WriteHeader(400)
				_, _ = w.Write([]byte(`{"msg":"Invalid Refresh Token"}`))
				return
			}
			refreshes.Add(1)
			tokens(w, "a2")
		}
	})
	mux.HandleFunc("GET /rest/v1/poker_ranges", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer a2" {
			w.WriteHeader(401)
			return
		}
		_, _ = w.Write([]byte(`[{"name":"BB vs SB"}]`))
	})
	// Writes: echoes what it got, so the test sees method, body and Prefer.
	mux.HandleFunc("/rest/v1/poker_spot_studies", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer a2" {
			w.WriteHeader(401)
			return
		}
		switch r.Method {
		case "POST":
			if r.Header.Get("Content-Type") != "application/json" || r.URL.Query().Get("on_conflict") != "id" {
				w.WriteHeader(400)
				return
			}
			body, _ := io.ReadAll(r.Body)
			w.WriteHeader(201)
			_ = json.NewEncoder(w).Encode(map[string]string{"prefer": r.Header.Get("Prefer"), "body": string(body)})
		case "DELETE":
			w.WriteHeader(204)
		default:
			w.WriteHeader(409)
			_, _ = w.Write([]byte(`{"message":"conflict"}`))
		}
	})
	meta := map[string]any{"full_name": "A"}
	mux.HandleFunc("/auth/v1/user", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer a2" || r.Header.Get("apikey") != "key" {
			w.WriteHeader(401)
			return
		}
		if r.Method == "PUT" {
			var body struct {
				Data map[string]any `json:"data"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			for k, v := range body.Data {
				meta[k] = v
			}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"id": "u1", "user_metadata": meta})
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv, challenge, refreshes
}

func TestSignInAndRest(t *testing.T) {
	srv, challenge, refreshes := fakeSupabase(t)
	path := filepath.Join(t.TempDir(), "account.json")
	a := New(srv.URL, "key", path)
	ctx := context.Background()

	if _, err := a.Rest(ctx, "poker_ranges"); err != ErrSignedOut {
		t.Fatalf("signed out: %v", err)
	}
	if _, err := a.Prefs(ctx); err != ErrSignedOut {
		t.Fatalf("prefs signed out: %v", err)
	}
	if err := a.Callback(ctx, "good"); err == nil {
		t.Fatal("a callback without a sign-in started must fail")
	}

	u, err := a.LoginURL("http://127.0.0.1:7878/auth/callback")
	if err != nil {
		t.Fatal(err)
	}
	pu, _ := url.Parse(u)
	*challenge = pu.Query().Get("code_challenge")
	if pu.Path != "/auth/v1/authorize" || pu.Query().Get("provider") != "google" ||
		pu.Query().Get("redirect_to") != "http://127.0.0.1:7878/auth/callback" {
		t.Fatalf("authorize URL: %s", u)
	}
	if err := a.Callback(ctx, "good"); err != nil {
		t.Fatal(err)
	}
	if st := a.Status(); !st.SignedIn || st.Email != "arthur@example.com" {
		t.Fatalf("status: %+v", st)
	}

	raw, err := a.Rest(ctx, "poker_ranges")
	if err != nil || string(raw) != `[{"name":"BB vs SB"}]` || refreshes.Load() != 1 {
		t.Fatalf("rest: %s %v (refreshes %d)", raw, err, refreshes.Load())
	}

	// Writes go through RestDo: body, Prefer, any 2xx is fine, errors say why.
	raw, err = a.RestDo(ctx, "POST", "poker_spot_studies?on_conflict=id", []byte(`[{"name":"x"}]`), "return=representation")
	if err != nil || !strings.Contains(string(raw), `"prefer":"return=representation"`) || !strings.Contains(string(raw), `[{\"name\":\"x\"}]`) {
		t.Fatalf("rest POST: %s %v", raw, err)
	}
	if raw, err = a.RestDo(ctx, "DELETE", "poker_spot_studies?id=eq.1", nil, ""); err != nil || len(raw) != 0 {
		t.Fatalf("rest DELETE: %q %v", raw, err)
	}
	if _, err = a.RestDo(ctx, "PATCH", "poker_spot_studies", []byte(`{}`), ""); err == nil || !strings.Contains(err.Error(), "409: conflict") {
		t.Fatalf("rest PATCH error: %v", err)
	}

	// Settings live in user_metadata; saving merges, keeping other keys.
	if _, err := a.SetPrefs(ctx, map[string]any{"poker_palette": "pastel"}); err != nil {
		t.Fatal(err)
	}
	if m, err := a.Prefs(ctx); err != nil || m["poker_palette"] != "pastel" || m["full_name"] != "A" {
		t.Fatalf("prefs: %v %v", m, err)
	}

	// The session survives a restart.
	b := New(srv.URL, "key", path)
	if st := b.Status(); !st.SignedIn || st.Email != "arthur@example.com" {
		t.Fatalf("reloaded: %+v", st)
	}
	if err := b.Logout(ctx); err != nil || b.Status().SignedIn {
		t.Fatalf("logout: %v", err)
	}
	if c := New(srv.URL, "key", path); c.Status().SignedIn {
		t.Fatal("still signed in after logout")
	}
}

func TestWrongVerifierRefused(t *testing.T) {
	srv, challenge, _ := fakeSupabase(t)
	a := New(srv.URL, "key", filepath.Join(t.TempDir(), "account.json"))
	_, _ = a.LoginURL("http://127.0.0.1:7878/auth/callback")
	*challenge = "something else" // a code issued for another verifier
	if err := a.Callback(context.Background(), "good"); err == nil || a.Status().SignedIn {
		t.Fatalf("a code for another verifier was accepted: %v", err)
	}
}
