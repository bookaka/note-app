# Spike S1: pure-Go Yjs port (task T7)
Date: 2026-11-04. Result: **GO** for `github.com/Deln0r/ygo` v1.31.0 as the engine behind `yjs.Engine`.

## What was tested
Six fixtures exported from the real P1 editor schema (`p1-reference/fixtures`, copied to `apps/api/internal/yjs/testdata`): a formatted note with image and Vietnamese text, two clients editing one paragraph, deletes plus an image, a 105,890-character note, concurrent inserts at the same index with an overlapping delete, and a 300-update typing history. Test file: `apps/api/internal/yjs/spike_test.go`; JS reader: `apps/mobile/src/yjs-fixtures/verify-go-output.ts` (real Yjs and the editor schema, run by Node).

## Pass criteria and results
| Criterion (from the plan) | Result |
|---|---|
| Go reads every fixture and gets the same structure and text as the JS reference | PASS for all six (element-name sequence and concatenated text) |
| Go merge applied in JS gives the same ProseMirror JSON as the JS reference, for every fixture | PASS (6/6 `merged`) |
| A snapshot re-encoded by Go and applied in JS equals the original document | PASS (6/6 `snapshot`) |
| `Diff`: base + Go diff = the full document, diff smaller than the full state | PASS (checked in Go and in JS) |
| Concurrent edits converge whatever the delivery order, including an update arriving before its dependency | PASS (4 orders for each of two fixtures) |
| `Validate` accepts real updates, rejects truncated and random bytes, never panics | PASS (6 fixtures accepted; 200 random samples, truncations and trailing bytes: accepted at most 3; no panic in `ValidateUpdate` or `ApplyUpdate`) |
| Compaction of the 105,890-character note at most 5 s and 512 MB | PASS: apply 2.1 ms, merge 2.6 ms, re-encode 0.5 ms, validate 2.6 ms, read tree 38 ms, 85.6 MB allocated in total (update size 199,436 bytes) |
| Cost of `Validate` per small update | PASS: well under 1 ms (301 updates measured together; the timer reads 0 s per update) |
| The JS verifier really fails on wrong data | PASS (negative run: a swapped output reported 2 FAILED, exit code 1) |

## Facts about the candidate
- Licence MIT. Module `github.com/Deln0r/ygo`, tag v1.31.0 (the newest listed on 2026-11-04; its README mentions an external security audit as open work, so it has not been audited). Pure Go, no cgo. Public API used: `NewDoc`, `ApplyUpdate`, `EncodeStateAsUpdate`, `EncodeStateVector`, `EncodeStateVectorFromUpdate`, `MergeUpdates`, `DiffUpdate`, `ValidateUpdate`, `XmlFragmentIn`/`XmlElement`/`XmlText.ToDelta`.
- `ValidateUpdate` is V1 only and bounds nothing: the server must cap payload size before calling it (the plan already caps updates at 4 MiB).
- Documented limits that matter later: `Transact` has no rollback on panic; read methods deadlock if called inside a write transaction; subdocuments are not synced (we do not use them); apply speed on a large benchmark is slower than JS Yjs (our measured large note is 2 ms, so not a problem at this size).
- The module pulls extra dependencies (for example a SQLite driver) into `go.sum` through packages we do not import; the binary only links what the root package imports.
- `reearth/ygo` (v1.55.0) was not evaluated beyond its API listing, because the first candidate passed every criterion. It stays the named alternative if `Deln0r/ygo` is ever found wanting; `Engine` is the seam.

## Limits of this spike (not proven)
- Fixtures come from one editor schema and a few shapes of edit. Real notes with tables, nested lists or very long histories are untested. Fuzzing was small (200 random samples).
- The reference is JS Yjs run on the same machine; byte equality was not required (only identical documents).
- Memory was measured as total allocation during the operations, not peak resident size.

## Decision
GO. T8 builds the `yjs.Engine` interface and adapter on `Deln0r/ygo` v1.31.0 (pinned), recovering any panic into an error. The risk of a hidden incompatibility stays open as RI1/RI13 until the first-pass tests in T22 to T26 run on this engine; those tasks include the same JS read-back checks.

## Addendum after the independent review (same day)
The reviewer found no blocker against the GO and asked for these; all were done:
- **Emoji / UTF-16 offsets:** a seventh fixture (`emoji-offsets`: emoji, a concurrent delete and a concurrent insert around them) passes in Go and in the JS read-back.
- **Diff from the middle of a history:** `deletes-and-image`, `same-position-and-overlapping-delete`, `concurrent-same-paragraph` and `emoji-offsets` are diffed from every earlier cut (known state + diff = full state) in Go. The JS read-back of a diff still covers only `concurrent-same-paragraph`.
- **Limits:** incoming updates 4 MiB (`MaxUpdateBytes`), stored states and merge inputs/outputs 16 MiB (`MaxStateBytes`); both enforced and tested. `Diff` requires a complete state (snapshot plus every later update merged); the library drops blocks whose dependencies are missing, so compaction must merge the whole log.
- **Garbage input:** asserted exactly (only an empty input is accepted); validated updates also merge. A garbage state vector is rejected. Engine calls run concurrently without error.

## Limits that remain (stated plainly)
- The Go-side comparisons check element names and text; marks, heading levels, checkbox states and image sources are checked only through the JS read-back, which covers merged state and snapshot for every fixture but diffs for one fixture.
- Not covered: links, code marks, tables, nested lists, blockquotes, hard breaks, concurrent formatting conflicts.
- The fuzzing is small (random bytes, a truncation, trailing bytes). There is no mutation fuzzing of valid updates and no hostile structured input (huge declared lengths, deep nesting). A recover() cannot catch an out-of-memory or stack-overflow crash, so "never panics" is not "cannot crash the process". The 4 MiB cap and the per-update size check bound the risk; T24 adds a hostile-frame test at the socket.
- "Per update" validation timing could not be resolved by the Windows timer (301 updates measured together); a benchmark is needed if it ever matters.
- Memory is total allocation, not peak resident size. The large note is a single 199 KB update, not a long tombstone-heavy history.
- Supply chain: one maintainer, no external audit, newest tag v1.31.0 when checked, and the module drags a SQLite driver into `go.sum` (not linked into our binary). `reearth/ygo` remains unevaluated. Byte equality with JS output was not required; clients only need an equivalent document.
