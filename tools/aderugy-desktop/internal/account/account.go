// Package account signs aderugy-desktop in to aderugy.fr (Supabase Auth) and reads
// and writes the user's own rows through PostgREST, under row level security.
//
// Sign-in is the site's: Google, through Supabase, in the system browser (Google
// refuses sign-in inside an embedded webview). The PKCE flow comes back to the
// bridge's loopback port:
//
//  1. LoginURL: a code verifier and a state are kept; the browser opens
//     {supabase}/auth/v1/authorize?provider=google&redirect_to=http://127.0.0.1:PORT/auth/callback&code_challenge=…
//  2. Google → Supabase → http://127.0.0.1:PORT/auth/callback?code=…
//     (no state parameter: the code is bound to the verifier's challenge,
//     so a code aderugy-desktop didn't ask for can't be exchanged, and the
//     redirect URL stays an exact match for Supabase's allow-list)
//  3. Callback: POST {supabase}/auth/v1/token?grant_type=pkce {auth_code, code_verifier}
//     → access and refresh tokens, kept in %APPDATA%\aderugy-desktop\account.json.
//
// The redirect URL must be in Supabase's allow-list (Authentication → URL
// Configuration → Redirect URLs), or Supabase sends the browser to the Site
// URL instead and the bridge never gets the code.
package account

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// ErrSignedOut: no session (never signed in, signed out, or the refresh token
// was refused).
var ErrSignedOut = errors.New("not signed in to aderugy.fr")

type session struct {
	AccessToken  string    `json:"accessToken"`
	RefreshToken string    `json:"refreshToken"`
	ExpiresAt    time.Time `json:"expiresAt"`
	Email        string    `json:"email"`
	UserID       string    `json:"userId"`
}

type pending struct {
	verifier string
	redirect string
	at       time.Time
}

// Account is safe for concurrent use.
type Account struct {
	URL  string // https://<ref>.supabase.co
	Key  string // publishable (anon) key
	path string // where the session is kept

	HTTP *http.Client

	mu      sync.Mutex
	sess    *session
	pending *pending // the latest sign-in started
}

// New loads the session kept at path, if any.
func New(supabaseURL, key, path string) *Account {
	a := &Account{
		URL:  strings.TrimRight(supabaseURL, "/"),
		Key:  key,
		path: path,
		HTTP: &http.Client{Timeout: 20 * time.Second},
	}
	if b, err := os.ReadFile(path); err == nil {
		var s session
		if json.Unmarshal(b, &s) == nil && s.RefreshToken != "" {
			a.sess = &s
		}
	}
	return a
}

// Status is what the window shows.
type Status struct {
	SignedIn bool   `json:"signedIn"`
	Email    string `json:"email,omitempty"`
}

func (a *Account) Status() Status {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.sess == nil {
		return Status{}
	}
	return Status{SignedIn: true, Email: a.sess.Email}
}

// LoginURL starts a sign-in that comes back to redirect.
func (a *Account) LoginURL(redirect string) (string, error) {
	if a.URL == "" || a.Key == "" {
		return "", errors.New("no Supabase project configured")
	}
	verifier := randomString(64)
	sum := sha256.Sum256([]byte(verifier))
	challenge := base64.RawURLEncoding.EncodeToString(sum[:])
	a.mu.Lock()
	a.pending = &pending{verifier: verifier, redirect: redirect, at: time.Now()}
	a.mu.Unlock()

	v := url.Values{}
	v.Set("provider", "google")
	v.Set("redirect_to", redirect)
	v.Set("code_challenge", challenge)
	v.Set("code_challenge_method", "s256")
	return a.URL + "/auth/v1/authorize?" + v.Encode(), nil
}

// Callback finishes the latest sign-in started with LoginURL.
func (a *Account) Callback(ctx context.Context, code string) error {
	a.mu.Lock()
	p := a.pending
	a.pending = nil
	a.mu.Unlock()
	if p == nil || time.Since(p.at) > 15*time.Minute {
		return errors.New("no sign-in was started from aderugy-desktop, or it expired: start it again from the window")
	}
	if code == "" {
		return errors.New("Supabase sent no code")
	}
	s, err := a.token(ctx, "pkce", map[string]string{"auth_code": code, "code_verifier": p.verifier})
	if err != nil {
		return err
	}
	return a.set(s)
}

// Logout forgets the session (the refresh token is revoked too, best effort).
func (a *Account) Logout(ctx context.Context) error {
	a.mu.Lock()
	s := a.sess
	a.sess = nil
	a.mu.Unlock()
	if s != nil {
		req, _ := http.NewRequestWithContext(ctx, "POST", a.URL+"/auth/v1/logout?scope=local", nil)
		req.Header.Set("apikey", a.Key)
		req.Header.Set("Authorization", "Bearer "+s.AccessToken)
		if res, err := a.HTTP.Do(req); err == nil {
			res.Body.Close()
		}
	}
	if err := os.Remove(a.path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// accessToken: the current one, refreshed when it expires within a minute.
func (a *Account) accessToken(ctx context.Context) (string, error) {
	a.mu.Lock()
	s := a.sess
	a.mu.Unlock()
	if s == nil {
		return "", ErrSignedOut
	}
	if time.Until(s.ExpiresAt) > time.Minute {
		return s.AccessToken, nil
	}
	ns, err := a.token(ctx, "refresh_token", map[string]string{"refresh_token": s.RefreshToken})
	if err != nil {
		var te *tokenError
		if errors.As(err, &te) && te.status >= 400 && te.status < 500 {
			// Refused (revoked, reused, expired): signed out for good.
			_ = a.Logout(ctx)
			return "", ErrSignedOut
		}
		return "", err
	}
	if err := a.set(ns); err != nil {
		return "", err
	}
	return ns.AccessToken, nil
}

type tokenError struct {
	status int
	msg    string
}

func (e *tokenError) Error() string { return fmt.Sprintf("Supabase sign-in (%d): %s", e.status, e.msg) }

func (a *Account) token(ctx context.Context, grant string, body map[string]string) (*session, error) {
	b, _ := json.Marshal(body)
	req, err := http.NewRequestWithContext(ctx, "POST", a.URL+"/auth/v1/token?grant_type="+grant, bytes.NewReader(b))
	if err != nil {
		return nil, err
	}
	req.Header.Set("apikey", a.Key)
	req.Header.Set("Content-Type", "application/json")
	res, err := a.HTTP.Do(req)
	if err != nil {
		return nil, fmt.Errorf("cannot reach aderugy.fr's sign-in: %w", err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if res.StatusCode != 200 {
		var e struct {
			Msg              string `json:"msg"`
			Message          string `json:"message"`
			ErrorDescription string `json:"error_description"`
		}
		_ = json.Unmarshal(raw, &e)
		msg := firstNonEmpty(e.ErrorDescription, e.Msg, e.Message, strings.TrimSpace(string(raw)))
		return nil, &tokenError{status: res.StatusCode, msg: msg}
	}
	var t struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
		ExpiresIn    int    `json:"expires_in"`
		ExpiresAt    int64  `json:"expires_at"`
		User         struct {
			ID    string `json:"id"`
			Email string `json:"email"`
		} `json:"user"`
	}
	if err := json.Unmarshal(raw, &t); err != nil || t.AccessToken == "" {
		return nil, errors.New("Supabase answered without a session")
	}
	exp := time.Now().Add(time.Duration(t.ExpiresIn) * time.Second)
	if t.ExpiresAt > 0 {
		exp = time.Unix(t.ExpiresAt, 0)
	}
	return &session{AccessToken: t.AccessToken, RefreshToken: t.RefreshToken, ExpiresAt: exp,
		Email: t.User.Email, UserID: t.User.ID}, nil
}

func (a *Account) set(s *session) error {
	a.mu.Lock()
	if s.Email == "" && a.sess != nil { // a refresh may not repeat the user
		s.Email, s.UserID = a.sess.Email, a.sess.UserID
	}
	a.sess = s
	a.mu.Unlock()
	b, _ := json.MarshalIndent(s, "", "  ")
	if err := os.MkdirAll(filepath.Dir(a.path), 0o700); err != nil {
		return err
	}
	tmp := a.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, a.path)
}

// Rest GETs {supabase}/rest/v1/<path> as the signed-in user and returns the
// JSON as is. Row level security decides what comes back.
func (a *Account) Rest(ctx context.Context, path string) ([]byte, error) {
	return a.RestDo(ctx, "GET", path, nil, "")
}

// RestDo: any PostgREST call as the signed-in user (POST, PATCH, DELETE…),
// body sent as JSON, prefer as the Prefer header ("" for none). Any 2xx is
// a success; the answer's body is returned as is (empty for 204).
func (a *Account) RestDo(ctx context.Context, method, path string, body []byte, prefer string) ([]byte, error) {
	tok, err := a.accessToken(ctx)
	if err != nil {
		return nil, err
	}
	var rd io.Reader
	if body != nil {
		rd = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, a.URL+"/rest/v1/"+strings.TrimLeft(path, "/"), rd)
	if err != nil {
		return nil, err
	}
	req.Header.Set("apikey", a.Key)
	req.Header.Set("Authorization", "Bearer "+tok)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if prefer != "" {
		req.Header.Set("Prefer", prefer)
	}
	res, err := a.HTTP.Do(req)
	if err != nil {
		return nil, fmt.Errorf("cannot reach aderugy.fr: %w", err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 32<<20))
	if res.StatusCode == http.StatusUnauthorized {
		return nil, ErrSignedOut
	}
	if res.StatusCode < 200 || res.StatusCode > 299 {
		var e struct {
			Message string `json:"message"`
		}
		_ = json.Unmarshal(raw, &e)
		return nil, fmt.Errorf("aderugy.fr answered %d: %s", res.StatusCode, firstNonEmpty(e.Message, string(raw)))
	}
	return raw, nil
}

func randomString(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)[:n]
}

func firstNonEmpty(s ...string) string {
	for _, x := range s {
		if strings.TrimSpace(x) != "" {
			return x
		}
	}
	return ""
}

// Prefs returns the signed-in user's settings: Supabase Auth's user_metadata
// ({} when there are none). They follow the account, not the machine.
func (a *Account) Prefs(ctx context.Context) (map[string]any, error) {
	return a.authUser(ctx, "GET", nil)
}

// SetPrefs merges these keys into the user's user_metadata and returns all of it.
func (a *Account) SetPrefs(ctx context.Context, prefs map[string]any) (map[string]any, error) {
	return a.authUser(ctx, "PUT", map[string]any{"data": prefs})
}

func (a *Account) authUser(ctx context.Context, method string, body any) (map[string]any, error) {
	tok, err := a.accessToken(ctx)
	if err != nil {
		return nil, err
	}
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, a.URL+"/auth/v1/user", rd)
	if err != nil {
		return nil, err
	}
	req.Header.Set("apikey", a.Key)
	req.Header.Set("Authorization", "Bearer "+tok)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := a.HTTP.Do(req)
	if err != nil {
		return nil, fmt.Errorf("cannot reach aderugy.fr: %w", err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if res.StatusCode == http.StatusUnauthorized {
		return nil, ErrSignedOut
	}
	var u struct {
		Meta map[string]any `json:"user_metadata"`
		Msg  string         `json:"msg"`
	}
	_ = json.Unmarshal(raw, &u)
	if res.StatusCode != 200 {
		return nil, fmt.Errorf("aderugy.fr answered %d: %s", res.StatusCode, firstNonEmpty(u.Msg, string(raw)))
	}
	if u.Meta == nil {
		u.Meta = map[string]any{}
	}
	return u.Meta, nil
}
