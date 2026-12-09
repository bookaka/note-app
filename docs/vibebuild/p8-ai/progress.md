# P8 progress ledger

Spec: docs/vibebuild/p8-ai/design.md. Inline, autonomous. The user asked (2026-11-21) to build P8 as a
strategy and add the AI provider later: no vendor is wired in, no API key is used, nothing is sent
anywhere. No git commits.

## Tasks
| # | Task | State |
|---|------|-------|
| 1 | Migration 0016 (`ai_consents`, `ai_usage`) | done |
| 2 | `internal/ai`: `Provider` strategy and registry (`disabled` default, `echo` test double; unknown name stops the server) | done |
| 3 | `ai.Service`: consent per notice version, atomic daily caps (requests and tokens), readable-notes-only context (Read grant per note, deleted/purged/unreadable dropped silently), fixed system prompt (note text is data), note markers that a note cannot close, per-note and total size limits with `truncated` | done |
| 4 | HTTP routes (`GET /v1/ai`, consent, summary, ask), error codes, OpenAPI, config (`AI_PROVIDER`, `AI_DAILY_REQUESTS`, `AI_DAILY_TOKENS`), compose, README ("Adding a provider") | done |
| 5 | Tests: provider registry and doubles (unit); consent gate, readable-only context incl. a shared note and a marker-closing title, nothing sent for unreadable notes, atomic cap under 6 concurrent requests, token accounting, truncation, provider failure, input checks, disabled service (integration, contract-checked) | done |
| 6 | App: `AiClient`, `contextNotes` (local search hits that are synced, max 8), `useAi` (off / consent / offline / cap messages), "Ask AI" screen (plain-text answer, notes used, truncation note), "Summarize with AI" in the note menu, vi/en texts | done |

## Evidence
- Go: every package passes with the integration tag; vet and gofmt clean.
- JS: `pnpm test` 322 passed; typecheck and lint clean; `pnpm sync:e2e` see STATUS.

## Not verified
- Any real AI answer (no provider yet): quality, refusals, latency, cost per answer.
- The consent text with the user (R6.AC7, RI10: confirm in P8 - recorded as open).
- The screens on a phone.
