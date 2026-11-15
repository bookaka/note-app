# P1 dev sync server: message shape and handshake (reference)
Archived on 2026-11-04 before `apps/server` was deleted (task T1 of p3a-api). The source is under `p1-server/` with the suffix `.archived` so tools do not run it. To restore the server, copy `p1-server/package.json` to `apps/server/package.json`, the `src/*.ts.archived` files to `apps/server/src/*.ts` and `test/online-merge.test.ts.archived` to `apps/server/test/online-merge.test.ts` (remove the suffix), then run `pnpm install`. `packages/shared/src/bridge.ts` stays in the repository (the archived `bridge.ts.archived` is only a snapshot of the P1 version).

## Transport
- WebSocket (library `ws`), one URL per note: `/doc/<id>` where `<id>` matches `[A-Za-z0-9_-]{1,64}`. Any other path is closed with code 1008 "bad path".
- No authentication, memory only, rooms never freed. Throwaway by design (rules PB1, PB2).
- Maximum message size 16 MiB at the socket (`maxPayload`); a payload larger than that raised an unhandled error that crashed the server (fixed by `socket.on("error")` and `wss.on("error")`). The Go gateway must never crash on an oversized or malformed message.

## Messages (JSON text frames)
```
{ "type": "sv",     "data": "<base64 Yjs state vector>" }
{ "type": "update", "data": "<base64 Yjs update>" }
```
- `data` is base64 (standard alphabet, padded), at most 8 * 1024 * 1024 characters (`MAX_PAYLOAD_CHARS` in `bridge.ts`), length a multiple of 4.
- Anything that is not valid JSON, not an object, or has another `type` is dropped with a warning (the connection stays open).

## Handshake and flow
1. On connect the server immediately sends `sv` with the state vector of its in-memory document for that note.
2. When its socket opens, the client sends its own `sv` (so the server returns what the client lacks). A client that receives `sv` answers only with `update` carrying `encodeStateAsUpdate(doc, receivedStateVector)` (what the server lacks); it does not send another `sv` in reply.
3. A received `sv` is answered with an `update` containing the diff for that state vector.
4. A received `update` is applied to the server document and relayed unchanged to the other sockets of the same note.
5. The client (`SyncClient`) reconnects with a growing backoff; backoff resets only after the first valid message.

## What the Go gateway keeps and changes
- Keeps: base64 payloads, an `update` relayed with its original bytes, a state-vector exchange for catch-up after reconnect.
- Changes (design 04, "Live socket"): the note id is a message (`open`), not part of the URL; the token is the first message (`auth`); frames carry the note id; `sync`, `ack`, `denied`, `rejected` frames are new; limits and close codes are defined.

## Fixtures
`fixtures/*.json` were produced by `apps/mobile/src/yjs-fixtures/export.ts` with the real editor schema. Each file: `{name, description, updates: [base64...], expected: {text, prosemirror}}`; applying the updates in order to a `Y.Doc` and reading the XML fragment `content` gives `expected`. `large-note.json` has 105,890 characters. There are six fixtures: formatted-sample, concurrent-same-paragraph, deletes-and-image, large-note, same-position-and-overlapping-delete (same-index inserts plus an overlapping delete) and typing-history (300 small updates). Each run of the exporter uses new random client ids, so the committed files are the reference; they are not regenerated in CI. The `expected` values come from the same JS Yjs code (a reference, not an independent oracle).
