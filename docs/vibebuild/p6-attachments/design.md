# P6 design: images and attachments

Status: decided autonomously (user: "continue with features", 2026-11-20). Inputs: ROADMAP P6;
R1.AC4, R7.AC4, BR2, BR10 (images 10 MB, other files 25 MB), US14; 04-design "Attachments"
(policy-checked upload, MIME check, orphan cleanup, deletion on purge); P4 shares.

## Intent
A note can hold images (shown in the text) and files (shown as a chip that opens the file). Adding
one works offline: it is kept on the device and uploaded later. Only people who can read the note can
download its attachments. Deleting a note for good deletes its attachments.

## Decisions
| # | Decision | Why |
|---|----------|-----|
| A1 | The note body refers to an attachment as `att:<attachment id>` (image `src`, file chip `id`), never by a server URL or a data URI | The Yjs doc stays small and server-independent; P1's data-URI images were a spike shortcut |
| A2 | Attachment ids are chosen by the client; the upload is `PUT /v1/notes/{id}/attachments/{attachment_id}` with the raw bytes; a repeat with the same bytes answers 200, different bytes 409 | Idempotent retries from the offline queue without an extra table |
| A3 | Rows are keyed by (note, attachment id) and point at a content-addressed blob (`sha256`). A recovered copy gets rows of its own pointing at the same blobs | The copy's text refers to the same `att:` ids; the download path stays "permission on this note" |
| A4 | Blobs live in a directory (`ATTACHMENTS_DIR`, its own compose volume) behind a small `BlobStore` interface (put, open, delete, list) | Works now with no cloud account; an S3-compatible store can replace it when the host is chosen (D18 of P3b) |
| A5 | Upload: Write permission on the note (owner or recipient). The type is sniffed from the bytes, never taken from the client: images (JPEG, PNG, GIF, WebP, HEIC) up to 10 MB, anything else up to 25 MB; a per-account total (default 1 GiB, `ATTACHMENT_QUOTA_BYTES`) | BR10; a client cannot label an executable as an image |
| A6 | Download: Read permission on the note, bearer token like every call. Images are served with their sniffed type, other files as `application/octet-stream` with `Content-Disposition: attachment`, always `X-Content-Type-Options: nosniff` and `Cache-Control: private, no-store` | No signed links needed while only the app downloads (the 04-design's short-lived links matter for a browser; recorded as a follow-up) |
| A7 | Purge (delete now, the 30-day job) deletes the note's attachment rows in the purge transaction; a sweep deletes blob files no row points at and older than one hour | Files are not transactional; the hour covers an upload whose row is not committed yet |
| A8 | Attachments removed from the text stay until the note is purged | Finding unreferenced ids needs the Yjs text on the server; cheap enough to defer for ~10 users |
| A9 | App: images are downscaled on the device before they are kept (longest side 2048 px, JPEG 0.8), so they are far below 10 MB and fit the editor bridge; files are kept as picked and refused at once over 25 MB | Faster sync and editor, and the limit message comes before any network use |
| A10 | App: a local `attachments` table (pending / uploaded / cached) and an upload step in the sync pass after the note exists on the server; downloads go into a cache on first view | US14 "offline attach: queued, uploads later" |
| A11 | Editor: the web view shows `att:` images by asking the app for them (`needAsset` → `asset` with a data URI read from the local file); files render as a chip; tapping a chip asks the app to open it | The web view cannot read app files or send the bearer token itself |

## API
| Call | Who | Answer |
|------|-----|--------|
| `PUT /notes/{id}/attachments/{attachment_id}?name=<file name>` | Write | 201 Attachment; 200 same bytes again; 409 `conflict` other bytes; 413 over the limit; 415 `unsupported_type` (empty body); 409 `quota_exceeded` |
| `GET /notes/{id}/attachments` | Read | the note's attachments (metadata) |
| `GET /notes/{id}/attachments/{attachment_id}` | Read | the bytes |

## Tests
- Upload/download as owner and recipient; a stranger and a revoked recipient get 404 on download
  (the permission test of the plan); sniffed type beats the client's; limits per kind; quota;
  idempotent retry; purge deletes rows and the sweep deletes files; a recovered copy can show the
  images of the deleted note.
- App: queue states, upload after the note is on the server, offline stays pending, size refusal,
  download cache, the editor bridge messages.
