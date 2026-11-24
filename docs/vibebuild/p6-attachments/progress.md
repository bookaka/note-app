# P6 progress ledger

Spec: docs/vibebuild/p6-attachments/design.md. Inline, autonomous ("continue with features",
2026-11-20). No git commits. Environment as in P3b-P5.

## Tasks
| # | Task | State |
|---|------|-------|
| 1 | Migration 0015 (attachments: note, id, uploader, kind, sniffed type, name, size, sha256) | done |
| 2 | `internal/attachments`: content-addressed `FSStore`, upload (permission first, sniffed type, per-kind limits, quota, idempotent), list, download, sweep | done |
| 3 | Purge deletes rows; recovered copies get rows for the same blobs; hourly sweep of unreferenced blobs | done |
| 4 | HTTP routes (PUT/GET bytes, list), safe download headers, OpenAPI, config (`ATTACHMENTS_DIR`, `ATTACHMENT_QUOTA_BYTES`), compose volume, Dockerfile, README | done |
| 5 | Integration tests (storage, sniffing, recipient upload, permission on download incl. stranger / other note / revoked / no token, limits, quota, purge + sweep, recovered copy) | done |
| 6 | Shared bridge: `insertFile`, `needAsset`, `openAsset`, `asset` (image data URIs only), `attachmentRef` | done |
| 7 | Editor web: `att:` images through a node view that asks the app; file chips as `att:` links (Link protocols) that ask the app to open; no new Yjs node type | done |
| 8 | App: local schema v4, store functions, `AttachmentSync` (upload after the note is on the server, 401 refresh, drop with a warning on permanent refusals, download cache), expo glue (pick, shrink, keep, read, open, transfer, orphan cleanup), note screen actions, vi/en | done |
| 9 | Tests: store/transfer unit tests, image type sniffing, bridge validation, e2e with the real server (offline add → upload → recipient download → refused after revoke) | done |

## Deviations
- Range requests are not supported on download (the contract requires every 4xx to use `ErrorBody`,
  and Go's `ServeContent` answers 416 in plain text); files are at most 25 MB.
- No new node type in the shared Yjs schema (protected area): images keep the `image` node with an
  `att:` src, files use the existing `link` mark with an `att:` href.
- `sync:e2e` got its own attachments directory: the first run wrote test bytes under
  `apps/api/data/` (the server's relative default). That directory was deleted and is now git-ignored.

## Evidence
- Go: every package passes with the integration tag; vet and gofmt clean.
- JS: `pnpm test` 308 passed; `pnpm sync:e2e` 20 passed (new: attachments end to end);
  typecheck, lint clean; the editor bundle was rebuilt (`pnpm build:editor`).

## Not verified
- Picking, shrinking, showing and opening attachments on a phone (expo modules are type-checked
  only); the iOS photo permission text; HEIC photos from iPhones (converted to JPEG by the shrink
  step, untested).
- (Docker: the attachments volume and its ownership verified on 2026-11-24, p9-release/progress.md.)

## Minor (deferred)
- Attachments removed from the text stay on the server until the note is purged (A8).
- No signed download links: needed only when a browser client exists.
- No per-note attachment list in the UI (the text is the list).
