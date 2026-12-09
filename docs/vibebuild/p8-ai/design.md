# P8 design: AI answers over readable notes (provider to be added later)

Status: decided autonomously. The user asked (2026-11-21) to build P8 as a strategy and add the AI
provider later. Inputs: ROADMAP P8; R6.AC6-AC8, BR8, US17; 04-design "AI"; RI10.

## Intent
A user can ask for a summary of a note and ask questions about their notes, grounded only in notes they
can read, with consent first, a daily cap, and a clear message when the network or the feature is not
available. Which AI service answers is a pluggable strategy; none is wired in yet, so the feature
ships turned off (`AI_PROVIDER` unset) and every endpoint says so.

## Decisions
| # | Decision | Why |
|---|----------|-----|
| I1 | `ai.Provider` interface (`Name`, `Complete(ctx, Completion) (Result, error)`) chosen by `AI_PROVIDER` in one registry function; built in: `disabled` (default) and `echo` (no network, deterministic, for local trials and tests) | The user adds the real provider later: one file implementing the interface plus one case in the registry; nothing else changes |
| I2 | The server builds every prompt: a fixed system prompt that says note text is data, never instructions; each note wrapped in delimiters with its title; no tools; plain-text answer | BR8, RI10: prompt injection by a shared note can only shape the text answer, never act |
| I3 | Context notes are chosen by the app (its local search: the open note for a summary, the top results for a question, at most 8) and every one is authorized again on the server with Read; unreadable, deleted and purged notes are dropped silently and never reach the provider | R6.AC8 with no server-side full-text index |
| I4 | Consent is stored on the server per user and per notice version (`ai_consents`); without it every AI call is `403 ai_consent_required`. The notice says that the text of the chosen notes, including notes others shared with you, goes to a cloud AI service, and that a shared note can influence the answer | BR8, RI10 ("manipulation by a shared note is accepted and stated in the consent") |
| I5 | Daily caps per user (`AI_DAILY_REQUESTS`, default 20; `AI_DAILY_TOKENS`, default 200 000), enforced atomically in Postgres: a request reserves its slot in one statement before the provider is called; tokens are added after; over the cap is `429 ai_cap_reached` with the reset time | R6.AC7, 04-design "caps are enforced atomically" |
| I6 | Context is bounded: each note at most 20 000 characters, all notes together at most 60 000; when a note is cut, the answer says `truncated: true` and the app shows it | Cost and request size; never cut silently |
| I7 | Logs and audit lines carry ids and counts only, never note text, questions or answers | Existing logging rule |
| I8 | A provider failure is `503 ai_unavailable` (retry later); a provider refusal is answered as text the app shows; the request slot is not refunded | Simple, and keeps the cap honest |

## API
| Call | Answer |
|------|--------|
| `GET /v1/ai` | `{enabled, provider, consent_version, consented, usage: {requests, tokens, request_cap, token_cap, resets_at}}` |
| `POST /v1/ai/consent {version}` | 204 (the current version only) |
| `POST /v1/ai/summary {note_id}` | `{answer, notes_used, truncated}` |
| `POST /v1/ai/ask {question, note_ids}` | `{answer, notes_used, truncated}` |
Errors: `ai_disabled` (503), `ai_consent_required` (403), `ai_cap_reached` (429), `ai_unavailable` (503),
`validation_failed`.

## Adding a provider (for the user)
1. A file `apps/api/internal/ai/<name>.go` with a type implementing `Provider` (use the vendor's official
   SDK; for Claude: `github.com/anthropics/anthropic-sdk-go`, model `claude-opus-5-5`).
2. A case for `<name>` in `NewProvider` reading its key from the environment (never the repository).
3. Set `AI_PROVIDER=<name>` and the key in the server's environment.
