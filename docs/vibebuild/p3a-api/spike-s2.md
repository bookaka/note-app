# Spike S2: Authboss behind a bearer-token layer (task T9)
Date: 2026-11-04. Result: **GO with the pre-approved fallback.** Password sign-in works through Authboss as a bearer-token JSON API (the user's choice). Authboss's own OAuth2 module does not fit (cookie state, no PKCE, no ID-token checks), so Google sign-in uses `golang.org/x/oauth2` + `coreos/go-oidc` directly, as the user pre-approved on 2026-11-04. No stop-and-ask condition was triggered ((a) and (d) both pass).

## What Authboss is, as found in the source (v3.5.3, MIT)
- The module path moved: `github.com/volatiletech/authboss/v3` no longer resolves; the maintained path is `github.com/aarondl/authboss/v3` (last tag v3.5.3). Another sign that the project has changed hands; keep the dependency isolated.
- It is built for cookie sessions and server-rendered pages. Its `auth` module's login handler loads the user, compares the password with bcrypt, fires events, writes a "session" value through a `ClientStateReadWriter`, and redirects.

## Results against the pass criteria
| Criterion | Result | How |
|---|---|---|
| (a) Email or username + password returns our bearer token | PASS | `NewBoss` (`internal/auth/boss.go`, 242 lines): custom JSON body reader, responder, redirector, error handler; a `bearerState` replaces the cookie session; an after-login event handler mints our session and writes `{token, expires_at, user}`. Email (any case) and username both work. |
| Failed logins give one generic answer and no session | PASS | wrong password and unknown user return the same 401 body; no token, no session created |
| Unknown user costs the same time as a known one | PASS | `Load` returns a stand-in user with an unmatchable bcrypt hash, so Authboss still compares. A mutation that returned "not found" instead made the timing test fail |
| (d) A revoked session is rejected at once | PASS | `bearerState.ReadState` asks the session store on every request; after `Revoke` the next request has no user. A token in the URL or a cookie, a missing or malformed header, and `Basic` are all ignored |
| No sign-up, recovery or confirm routes | PASS | only the `auth` module is loaded; `register`, `recover`, `confirm` answer 404 |
| Body limits | PASS | bodies over 8 KiB, non-JSON and empty bodies are rejected (400) and create no session |
| (b) Google link-only | PASS with the fallback (below) | `internal/auth/google.go` against `internal/auth/fakeidp` (a fake OIDC provider that signs real RS256 ID tokens) |
| (c) Negative tests | PASS | unverified email, wrong issuer, wrong audience, wrong nonce, expired ID token, state that does not match, replayed/missing/unknown state, wrong PKCE verifier, reused or expired login code, redirect not in the allow-list, missing or malformed challenge, a changed email on a linked subject (still signs in as the linked account), a second Google account with the same verified email (refused), unknown identity (nothing created: no user, link or code) |
Mutation checks (temporary breaks, then restored) confirmed the tests catch: ignoring `email_verified`, skipping the nonce check, allowing a second Google account to link by email, and skipping the dummy hash.

## Why Authboss's OAuth2 module was not used
Read from `oauth2/oauth2.go`:
- `Start` puts the state in the Authboss client state (cookie/session). Our flow starts with an API call from the app and finishes in the system browser, which has no such cookie. A cookie-based state does not carry across.
- It builds the URL with `AuthCodeURL(state)`: no PKCE, no nonce.
- It exchanges the code and then calls `FindUserDetails` with the access token. It never verifies an ID token (issuer, audience, expiry, nonce).
- It always calls `NewFromOAuth2` and `SaveOAuth2` and stores the provider's access and refresh tokens on the user; refusing creation would depend entirely on our storer.
These breach AR3.AC6/AC7 (PKCE, ID-token checks, no provider tokens kept). Per the design this triggers the pre-approved fallback, which is what `GoogleFlow` is.

## Cost comparison with approach A1 (no Authboss)
A1 would replace the 242 lines of Authboss adapters and the dependency with roughly 60 lines: load the user, compare bcrypt, mint the session. Authboss here contributes only the login handler's control flow and its hasher; everything that matters (bearer sessions, JSON, generic errors, timing, body limits) is our code. It also logs the identifier a user typed by default (silenced with a discard logger), and its module path has moved. The user chose Authboss; it works, and all of it lives in `boss.go`, so replacing it later is a small, isolated change. This is reported so the user can decide to drop it, not as a reason to stop.

## Limits (not proven)
- The fake provider stands in for Google. Real Google's discovery document, its `email_verified` semantics, `hd` claims and consent screen are untested (PR13). go-oidc has special handling for Google's two issuer spellings (`https://accounts.google.com` and `accounts.google.com`), not exercised here.
- Storage is in memory (`memstore_test.go`); the PostgreSQL implementations, the per-identifier throttle and the Gin wiring are tasks T13, T14 and T16.
- Authboss is mounted on a plain `http.ServeMux` here; behaviour under Gin (path handling, `StripPrefix`, body re-reading by a throttle middleware) is checked in T14.
- Mutation checks were run by hand, not kept as tests.
