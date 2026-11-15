# Measurements: p3a-api

## T21: five devices, one account (2026-11-14, re-run after the test gained a second account)

Test: `apps/api/internal/e2e/fivedevices_test.go` (`go test -tags integration ./internal/e2e`; `POLL_EVERY=3s` runs it at the app's interval). Account "me" has five devices, each with its own session; a second account "other" works at the same time with two devices, so the feed must keep the accounts apart while they share one global sequence. Every device creates 6 notes and makes 12 edits at random short intervals (0 to 120 ms apart) while all seven devices poll `GET /v1/changes`. Edits target notes made by other devices of the same account, from the editing device's own (possibly stale) view.

Result per run: 90 + 36 writes, 522 observations (each write seen by each device of its account). Every device ended with exactly its account's notes (30 and 12) at the server's versions; versions add up to notes x 3 (no lost or duplicated write); each account's change log has exactly one row per write; each device received exactly its account's rows, strictly increasing, none from the other account; a patch by the other account to a "me" note answers 404. Passed 8 runs in a row at 250 ms and 2 runs at 3 s.

Two numbers are recorded per run:
- **visible**: from sending a write to the poll that first returned its row on a device (what a user waits for);
- **write**: how long the write request itself took (send to answer); it is part of "visible".

| poll interval | runs | visible p50 | visible p95 | visible max | write p50 | write p95 | write max |
|---|---|---|---|---|---|---|---|
| 250 ms | 8 | 213 to 263 ms | 354 ms to 1.57 s | 430 ms to 1.88 s | 42 to 67 ms | 158 to 585 ms | 198 ms to 1.80 s |
| 3 s | 2 | 1.22 to 1.80 s | 2.95 to 3.02 s | 3.08 to 3.10 s | 30 to 72 ms | 270 to 320 ms | 490 to 759 ms |

Against the 5 s requirement (AR5.AC5): at the app's 3 s interval the worst observed change took 3.1 s; the requirement holds with margin as long as the poll interval stays at about 4 s or less and writes stay well under a second. The test fails if any change takes more than 5 s.

What drives the spread: a change waits for the next poll (up to one interval) plus the write time. Write time is the variable part. All writers serialize on the `change_counter` row lock until commit (by design, see `internal/changelog`), so with seven writers at once a write can queue behind the others; on this PC it also swings with machine load. A first series on the same day, run while Docker Desktop was still starting other containers, gave visible max up to 2.6 s at 250 ms; the earlier single-account run on 2026-11-04 gave a max of 275 ms. No write hit the 3 s lock limit in any run (any failed write fails the test). This is evidence for RI4: acceptable for about ten users, worth watching when live editing (P5) adds more writes.

Limits of these numbers: one process on a Windows PC, in-memory HTTP calls (no network), a local Postgres container through Docker Desktop port forwarding, 7 devices, about 126 writes per run. It is not a production guarantee; real phones add network latency and sleeping radios. Phone-side polling timing is not measured here.

Mutation checks (made by hand, then reverted): the feed returning the cursor row again (`seq >= cursor`) fails this test (duplicate rows, sequence not strictly increasing); dropping the audience filter fails it (devices see the other account's notes and rows). An off-by-one in `has_more` does not fail this test (devices still catch up on the next poll, nothing is lost) but fails the T20 paging tests in `internal/changelog` and `internal/httpapi`.

## Other numbers from P3a-api (2026-11-14, same PC and limits as above)

| What | Number | Where |
|---|---|---|
| Change seen by other devices, app interval 3 s (AR5.AC5) | worst 3.1 s of 5 s allowed | T21, above |
| Two devices converging over a lossy link (15% drop, 20% reorder, up to 15 ms delay) | 100 of 100 seeded runs identical, every edit once | T25, `convergence_test.go` |
| Reconnect storm, five devices with 8 offline edits each, 10% frames lost | 10 of 10 runs: nothing lost or duplicated; 2 of 5 sockets refused at connect (3 per address waiting for auth) and fine on retry | T25 |
| Compaction | 200 typing updates or 1 MiB queue a note; merge of the 105,890-character note 2.6 ms (spike S1) | T26, `spike-s1.md` |
| Statements per multi-row write, each tested with a failure in between | 5 (create) to 23 (recovered copy) | T30, `consistency_test.go` |
| Kill during a write loop | killed after 156 stored updates in 52 notes: consistent | T30 |

None of these is a production guarantee: one process or one container on a Windows PC, a local
Postgres, loopback networking.
