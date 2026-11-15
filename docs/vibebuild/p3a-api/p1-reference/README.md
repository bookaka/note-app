# P1 reference (archive)

What is here, and why:

| Path | What |
| --- | --- |
| `protocol.md` | The P1 dev server's message shape and handshake (`sv` / `update`, base64, rooms per note), its limits, and the crash the Go gateway must never repeat. Also the restore steps. |
| `p1-server/` | The source of the throwaway Node dev server (`apps/server`, deleted in task T2), with the suffix `.archived` so no tool runs or lints it. |
| `fixtures/*.json` | Real Yjs updates exported from the P1 editor schema (exporter: `apps/mobile/src/yjs-fixtures/export.ts`). The Go server's tests use a copy in `apps/api/internal/yjs/testdata`. |

The dev server was replaced by the Go API (`apps/api`): its socket is `/v1/live`, documented in
`apps/api/api/live-protocol.md`. It differs from P1 on purpose: the token goes in the first frame, one
socket follows several notes (`open`), and frames are `{"t": ...}` objects. The P1 app code that talked
to the dev server (`SyncClient`) cannot connect until P3a-app moves it to the new protocol (RI21).

To bring the dev server back (for example to rerun a P1 demo), follow the restore steps at the top of
`protocol.md`. It has no authentication and must stay on a local network.

The sync-client tests of the mobile app still use the server code as a test helper:
`apps/mobile/src/test-support/test-sync-server.ts` (loopback only, never started on its own).
