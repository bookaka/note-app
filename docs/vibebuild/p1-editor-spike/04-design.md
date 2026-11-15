# Design: P1 Foundation and editor spike
Inputs: 01-requirements.md v1, 02-options.md (A first, B second), 03-plan.md v1, project-plan/04-design.md v4 (architecture), PROJECT.md. Version 1. Critique (offered on the standard track): declined by the user on 2026-11-03. Greenfield: no existing code to read. All library names are proposals and marked [to verify] until checked in the spike. No CLAUDE.md exists.

## Overview
```
 Android phone / emulator (Expo app, dev build)                 PC (local network only)
 +-------------------------------------------------+            +------------------------+
 | RN layer: sync client, persistence, dictation,  |  WebSocket | Dev sync server (Node) |
 |           bridge                                |<---------->| in-memory Yjs docs     |
 |   ^ postMessage (base64 Yjs updates, commands)  |            | no auth, throwaway     |
 |   v                                             |            +------------------------+
 | WebView: editor A (ProseMirror/TipTap) + Y.Doc  |
 |          (or editor B behind the same bridge)    |
 +-------------------------------------------------+
```
The Y.Doc and the editor live together in the web view (the binding needs them in one JavaScript context). The React Native layer owns persistence and the network, as in the project architecture (the sync engine is in the app, not in the editor), so later phases can sync a note while its editor is closed. The bridge is the same for editor A and B, so switching engines does not touch the RN layer.

## Changes by file (all new)
| Path | Purpose | Serves |
|------|---------|--------|
| `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `.gitignore` | Workspace root; one install command; shared TypeScript settings; ignore `.env*`, build output | FR1.AC1 |
| `eslint` and `prettier` config at the root | Lint and format rules from PROJECT.md | FR1.AC2 |
| `.env.example` | Variable names only (none needed yet besides a dev server port) | FR1.AC4 |
| `scripts/secret-scan.mjs` | Minimal local scan: fails on private-key blocks, common token patterns and any `.env*` file other than `.env.example` | FR1.AC3, AC4 |
| `.github/workflows/ci.yml` | Install, lint, typecheck, test, secret scan | FR1.AC3 |
| `packages/shared/src/doc-schema.ts` | Provisional Yjs document shape for a note body (one rich-text fragment) | FR2, FR3 |
| `packages/shared/src/bridge.ts` | Message types between the RN layer and the web view; message types for the dev server | FR2-FR4 |
| `apps/server/src/index.ts` | Throwaway WebSocket server holding Yjs docs in memory and relaying updates | FR3 |
| `apps/server/test/merge.test.ts` | Automated merge tests over real sockets | FR3.AC1, AC2, AC4 |
| `apps/mobile/app/index.tsx` | Single screen: editor, connection state, a dictation button, a "go offline" switch for testing | FR2-FR4 |
| `apps/mobile/src/editor-bridge.ts` | Sends and receives bridge messages, base64 Yjs updates | FR2, FR3 |
| `apps/mobile/src/sync-client.ts` | WebSocket client with reconnect and backoff; sends missing updates after reconnect | FR3.AC2, AC4 |
| `apps/mobile/src/persistence.ts` | Stores the Yjs state locally so a killed app keeps its edits | FR3.AC3 |
| `apps/mobile/src/dictation.ts` | Starts platform speech recognition and sends the result to the editor | FR4 |
| `apps/mobile/editor-web/` | The web editor bundle (editor A; editor B in `editor-web-b/` if the switch happens) built to a single HTML/JS asset loaded by the web view | FR2 |
| `docs/vibebuild/p1-editor-spike/manual-checks.md` | Step lists and result table for phone and emulator checks | FR2.AC2-AC4, FR3, FR4 |
| `docs/vibebuild/p1-editor-spike/go-no-go.md` | The report | FR5 |

## Interfaces and data
- **Bridge (RN <-> web view):** messages `ready`, `init(state)`, `update(update)`, `command(insertText | insertImage)`, `metrics(sizeAndTimings)`. Updates are Yjs binary updates, base64-encoded. Exact payloads are fixed when writing `bridge.ts`.
- **Dev server:** one WebSocket endpoint per note id; speaks the standard Yjs sync exchange (state vectors and updates) [to verify the y-protocols details]; keeps docs in memory; no authentication; listens on the local network only.
- **Provisional note body schema:** one rich-text fragment per Y.Doc. It is a spike schema (PB1) and is not the product schema.
- **Local persistence:** the full Yjs state, stored by the RN layer (storage choice in RI6).

## Behavior and error handling
- Normal flow: user edits in the web view; each Yjs update goes over the bridge to the RN layer, which stores it and sends it to the server; updates from the server go the other way.
- Offline: the app keeps editing and storing; on reconnect the sync client exchanges state vectors and sends only missing updates, with exponential backoff while the server is down (FR3.AC4).
- Kill and reopen: on start the RN layer loads the stored state into the web view, then syncs (FR3.AC3).
- Dictation: the RN layer sends `command(insertText)`; the web view inserts at the selection; if permission is denied the button shows "dictation unavailable" and the editor continues (FR4.AC3).
- Validation: bridge messages are checked for type and size; oversized or malformed messages are dropped and logged.
- Large note: the editor loads a 100,000-character fixture; load time and responsiveness are recorded in `metrics`.

## Security and permissions
- The dev server has no authentication (PB2): it binds to the local network, holds only fixture text, and is documented as throwaway; removing or locking it down is the first task of P3a.
- No real notes, accounts or secrets. `.env*` files are never read or committed; `scripts/secret-scan.mjs` enforces the second part.
- The web view loads only the bundled local editor asset, not remote pages; the bridge accepts messages only from it.
- Protected areas: the Yjs schema in `packages/shared` is provisional now; auth, permission module and migrations do not exist yet.

## Test strategy
| Tests | Maps to |
|-------|---------|
| `apps/server/test/merge.test.ts`: two Yjs clients over real sockets, same paragraph online; both offline then reconnect; server down at reconnect | FR3.AC1, AC2, AC4 |
| Unit test: formatting model round trip (headings, bold, italic, lists, checkboxes) on the document schema | FR2.AC1 |
| `scripts/secret-scan.mjs` run against a planted fake secret in a temp file | FR1.AC3 |
| Manual on phone and emulator, recorded in `manual-checks.md` | FR2.AC1-AC4, FR3.AC1-AC3, FR4.AC1-AC3 |
| Commands: install, lint, typecheck, test | FR1.AC1, AC2 |

## Traceability
| Design item | Requirement |
|-------------|-------------|
| Root workspace, configs, `.env.example` | FR1.AC1, AC2, AC4 |
| Secret scan and CI workflow | FR1.AC3 (BR11) |
| Web-view editor and bridge | FR2.AC1-AC4 |
| Dev server, sync client, persistence | FR3.AC1-AC4 (BR7) |
| Dictation module | FR4.AC1-AC3 |
| Report and manual checks | FR5.AC1-AC3 (PB3, PB4) |
Every requirement and acceptance criterion maps to a design item and a test; nothing serves no requirement.

## Alternatives considered
| Choice | Why | Rejected |
|--------|-----|----------|
| Sync and persistence in the RN layer, editor and Y.Doc in the web view | Matches the project architecture; works for later background sync | Everything inside the web view (would block background sync) |
| Same bridge for editors A and B | Switching engines is cheap and contained | Two separate integrations |
| Own minimal secret scan for now | No external tool decision in a spike | A maintained scanner (chosen in P3a, RI7) |
| In-memory dev server | Throwaway, nothing to migrate | A database (belongs to P3a) |

## Risks and issues
| ID | Risk or unresolved item | L / I | Affects | Handling | Decision needed | When |
|----|-------------------------|-------|---------|----------|-----------------|------|
| RI1 | Android WebView versions differ and may behave differently from the phone | M / M | Editor | Record WebView version in the report; test on phone and emulator | No | M2 |
| RI2 | How to bundle the web editor into the app (single built asset vs dev server) is unverified | M / M | `editor-web` | Use a single built asset; if the build tool fights Expo, serve it from the dev server during the spike and record it | No | M2 |
| RI3 | The speech and WebView modules probably need a development build, not Expo Go, which means a local Android SDK build [to verify] | M / M | Setup | Set up the dev build in M1/M2; stop and ask if blocked more than a day | No | M1-M2 |
| RI4 | Vietnamese composing input inside the web view | M / H | FR2.AC4 | Tested first on the phone; switch to editor B; both fail: no-go and ask (PB3) | No | M2 |
| RI5 | Dictation insertion may only append, not insert at the cursor | M / M | FR4 | Test in M4; record as a limit if so | No | M4 |
| RI6 | Where the Yjs state is stored for kill-and-reopen (SQLite vs file vs key-value) | L / M | Persistence | Pick the simplest that survives a kill; the real schema comes in P2 | No | M3 |
| RI7 | Own secret scan is minimal | M / L | CI | Replace with a maintained scanner in P3a; note in the report | No | P3a |
| RI8 | No git repository and probably no GitHub remote, so CI cannot run for real and the scan cannot read tracked files | H / M | FR1.AC3 | Run the same commands locally; scan the working tree; CI marked unproven without a remote | Decided 2026-11-03: no git repository for now; CI workflow written but unproven | Done |
| RI9 | Library versions, licences and Yjs support are unverified | M / M | All | Verify when choosing packages; pin versions; record in the report | No | M1-M2 |
| RI10 | Spike code and the unauthenticated dev server persist beyond P1 | M / H | Dev server | PB2; the report lists what to delete; P3a starts by removing it | No | P3a |
