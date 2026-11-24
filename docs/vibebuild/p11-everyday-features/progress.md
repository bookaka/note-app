# P11: everyday features

Status: built on 2026-11-24, decided autonomously (the user asked to build every remaining proposed
feature before testing). Not tried on a phone yet.

| # | Feature | Where | Decisions |
|---|---------|-------|-----------|
| 3 | Pin to top, Recent | local schema v6 `note_prefs`; list header "Recent"; note menu | Per device, not synced (how this person uses this phone); pinned first, newest pin on top |
| 4 | Search by attachment file name | `search-index.ts` | File names (separators as spaces) are indexed with the body. OCR of images is left for later (needs the AI provider) |
| 5 | Send as text / Export PDF | `src/export.ts`, note menu | Markdown through the share sheet (Zalo, Messenger, mail); PDF via expo-print + expo-sharing; attachments by name only; att: links never leave |
| 7 | Templates | `src/templates.ts`, `app/templates.tsx`, schema v6 `templates` | 3 built-ins (meeting minutes, weekly report, trip checklist) in the app's language; "Save as template" from a note; long-press ＋. A new note gets a fresh copy (new Yjs items) |
| 9 | Lock a note on this phone | `src/biometrics.ts`, `LockGate` | expo-local-authentication (biometrics or device passcode). A lock on this phone only, not encryption: the note still syncs. Locked notes show no snippet, their text and file names leave the search index, they never reach the widget; every way in (list, link, widget, reminder, history, comments) goes through the gate |
| 8 | Live cursors | live frame `cursor` (server relays, never stores; only between sockets present in the note; ≤512 bytes); `editor-web/cursors.ts`; `src/cursors.ts` | Yjs relative positions, so cursors follow concurrent edits; colour from the user id; dropped when the person leaves presence or after 60 s |
| 12 | Google sign-in in the app | `src/sync/google.ts`, `use-google.ts`, sign-in screen, Settings → "Link Google" | Uses the server's existing flow with PKCE; the app never sees Google tokens. Needs the server's Google settings and `notespike://auth/google` in `OAUTH_ALLOWED_REDIRECTS`; otherwise the app says the server does not offer it |
| 6 | Comments and @mentions | migration 0018 `note_comments`, `internal/comments`, 4 routes, `app/note/comments/[id].tsx` | Whoever can read a note can comment; author or owner removes (text cleared); a mention notifies only people who can read the note (others ignored silently); `mentioned` notices open the comments; purge removes comments |

Not built: **10, the web version** (now P13). It is a separate client (sign-in, sync, editor, offline store
in the browser) and deserves its own phase with its own design; nothing here blocks it (the server
and the editor bundle are ready for it).

## Tests
- Go: `comments_integration_test.go` (permissions, mentions, notices + feed, remove rules, revoke,
  purge), `TestCursorsReachOnlyTheOthersWithTheNoteOpen`; contract, grant lint and route lists
  updated; migration checksums recorded (18).
- JS: prefs (pin order, recent, lock + search, attachment names, cascade), templates (valid for the
  real editor schema, fresh copies, save/delete), export (Markdown, escaped HTML, file names),
  cursors (board, colours, bridge validation), Google (PKCE, redirect parsing), mentions.
- 20/20 Go integration packages, 351 JS tests, typecheck, lint, secret scan, Android bundle.
