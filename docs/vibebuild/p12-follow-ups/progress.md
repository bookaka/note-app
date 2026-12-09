# P12: follow-ups (widget ticks, personal item sync, OCR)

Status: built on 2026-11-24 at the user's request; decided autonomously. Not tried on a phone yet;
the iOS parts are written but not built (no macOS here).

## 1. Mark to-dos done from the widget
- Each widget item carries a key: the Yjs id of its task item (`client:clock`), the same on every
  device. A tap **marks** the item done (never toggles), so a repeated or late tap is harmless and
  the right item is found even after the note changed.
- Android: the circle's click runs the widget task (the app's JS, with or without the app on
  screen): one ordinary local edit through the shared store, then the widget redraws. An open
  note shows it at once (`DocHost.applyStored`).
- iOS 17+: an AppIntent button cannot run the app's JS, so it queues the tap in the App Group
  (`todoChecks`) and hides the item; the app applies the queue at start and on return to the
  foreground.
- Locked notes never reach the widget, and a stale tap on one is ignored.

## 2. Reminders, pins and templates follow the person between devices
- Server: migration 0019 `user_items` (one row per person, kind, id; data per kind checked
  strictly; removals kept; numbered by a sequence under a per-person advisory lock, so a reader
  following the cursor never skips a write). Routes: `GET /v1/me/items?after=`,
  `PUT|DELETE /v1/me/items/{kind}/{id}`. Last write to reach the server wins.
- App: schema v7. Reminders and pins no longer reference notes (they may arrive before their note;
  readers join live notes; a trigger removes them when the note leaves the device). `item_outbox`
  with a rev per item: the sync sends the item as it is (or its removal) and acknowledges only the
  rev it sent. A pending local change wins over an incoming one. Runs after every sync pass.
- Stays on each phone: the lock, "recent", and the widget's own pins.

## 3. Text in images (OCR), on the device
- Changed from the earlier idea (AI provider): `expo-text-extractor` (ML Kit on Android, Apple
  Vision on iOS) reads images on the phone. Nothing is sent anywhere, it works offline and costs
  nothing. A `TextRecognizer` strategy keeps it swappable.
- Schema v8: `attachments.ocr_text`, `ocr_done`. Images on the device are read a few at a time
  after store changes; the text (at most 5000 characters) joins the search index, except for locked
  notes. Each device reads its own copies; the text is not synced.

## Tests
- Go: `useritems_integration_test.go` (owner only, shapes, removals, cursor, paging, 40 concurrent
  writes against a cursor reader). Contract, grant lint, migration checksums (19).
- JS: widget keys and check-by-key after concurrent edits, queued iOS taps, item sync against a fake
  server (both directions, pending local change wins, rev ack, guest adoption), OCR (search, once,
  failures, locked notes), schema v8.
