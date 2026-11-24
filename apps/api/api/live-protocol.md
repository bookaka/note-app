# Live socket protocol (`/v1/live`)

WebSocket, text frames, each a JSON object with a `t` field. Payload bytes (Yjs state vectors and
updates) are base64, as in the P1 spike. The URL carries no token and no note id.

## Lifecycle

1. Connect to `/v1/live`. The first frame must be `auth` within 5 seconds, otherwise the server
   closes with 4001. Before `auth` no other frame is accepted (4005). At most 3 unauthenticated
   sockets per address are allowed at a time.
2. After `auth` the client follows notes with `open`, sends `update` frames for them, and may
   `close_note`. The server sends `sync`, `ack`, `denied`, `rejected` and relayed `update` frames.
3. An `update` is accepted only for a note the socket has opened (and not lost); otherwise the
   answer is `denied`. A client's updates are stored in the order it sent them.
4. A socket stays open until the client closes it, its session ends (4002), it breaks a limit, or
   the server shuts down (1001). The access token is checked only in `auth`: the socket outlives
   the token's 15 minutes and is not signed in again when the app refreshes its tokens (it follows
   the session, not the token). Losing one note never closes the socket (see `denied`). A new
   socket that would exceed the socket limits is accepted and closed at once with 4006. A client
   refused this way should retry after a random, growing wait (for example 0.5 s doubling up to
   30 s): several devices behind one network address that reconnect at once can meet the limit of
   3 sockets waiting for `auth`.

## Frames from the client

| Frame                                                                                    | Meaning                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `{"t":"auth","token":"<access token>","client_version":"1.2.3"}`                         | Sign in the socket with the access token (the JWT from `login`, `exchange` or `refresh`, at most 1024 characters). Its signature and expiry are checked, and that its session is alive and belongs to its user. Any failure closes with 4001 (an expired token: refresh, then reconnect); a longer token is an invalid frame (4005). An older client version closes with 4426. |
| `{"t":"open","note":"<uuid>","sv":"<base64 state vector, optional>"}`                    | Follow a note. The server checks access, then answers `sync` (or `denied`).                                                                                                                                                                                                                                                                                                    |
| `{"t":"update","note":"<uuid>","data":"<base64 Yjs update>","ref":"<client reference>"}` | Append an update. Answered by `ack`, or `rejected`/`denied`.                                                                                                                                                                                                                                                                                                                   |
| `{"t":"close_note","note":"<uuid>"}`                                                     | Stop following a note.                                                                                                                                                                                                                                                                                                                                                         |
| `{"t":"cursor","note":"<uuid>","data":"<base64, at most 512 bytes; empty clears>"}`      | Share this device's cursor or selection in a note it has open (P11). The data is the client's own encoding (two Yjs relative positions as JSON). Dropped silently unless the socket is present in the note; never stored. Counts toward the frame rate limit: send at most a few per second.                                                                                   |
| `{"t":"ping"}`                                                                           | Keep-alive; answered by `pong`.                                                                                                                                                                                                                                                                                                                                                |

## Frames from the server

| Frame                                                                                                                                              | Meaning                                                                                                                                                                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{"t":"sync","note":"<uuid>","data":"<base64>","head":123}`                                                                                        | What the client lacks: a diff for the state vector, or the snapshot plus later updates. `head` is the last update id included.                                                                            |
| `{"t":"ack","ref":"<client reference>","head":124}`                                                                                                | The update was validated, stored and committed.                                                                                                                                                           |
| `{"t":"update","note":"<uuid>","data":"<base64>"}`                                                                                                 | An update by another device of the same user, relayed with its original bytes after the transaction committed.                                                                                            |
| `{"t":"denied","note":"<uuid>"}`                                                                                                                   | The note cannot be followed: it belongs to someone else, does not exist, or was deleted or lost while followed. The server stops following it. Further updates for it are refused. The socket stays open. |
| `{"t":"rejected","note":"<uuid>","ref":"...","reason":"deleted"\|"purged"\|"too_large"\|"invalid","recovered_note_id":"<uuid, only for deleted>"}` | The update was not applied. For a deleted note a recovered copy owned by the editor was created.                                                                                                          |
| `{"t":"pong"}`                                                                                                                                     | Answer to `ping`.                                                                                                                                                                                         |
| `{"t":"presence","note":"<uuid>","users":[{"user_id":"<uuid>","email":"..."}]}`                                                                    | Who has the note open (one entry per person, the receiver included, sorted by email). Sent to everyone with the note open while two or more people have it open, and once more when it drops back to one. |
| `{"t":"cursor","note":"<uuid>","from":"<socket id>","user_id":"<uuid>","email":"...","data":"<base64>"}`                                           | Another socket's cursor in a note this socket has open (P11). `from` tells one person's devices apart; empty `data` means the cursor is gone. Drop the cursors of people who leave the presence list.     |

Normally one `open` is answered by one `sync`. If the server cannot combine the stored parts, it
sends them as several `sync` frames in a row (only the last carries `head`, the others have
`head: 0`); apply each one. Updates relayed while the sync is being prepared are sent after it, so
nothing committed in between is missed (an update may arrive twice; Yjs ignores duplicates).
`update` frames are relayed to every socket that has the note open: the owner's other devices and
the people it is shared with (P4). Someone whose access ends (revoked, left, removed from the team)
gets `denied` for the note at once; the others are not affected.

Presence (P5): a socket counts as present in a note once its `open` succeeded (a refused `open`
never shows up), until `close_note`, `denied` or the socket closes. A note edited alone gets no
presence frames. Clients should keep the socket alive with `ping` (for example every 25 s) and treat
a missing `pong` as a lost connection; after the app comes back from the background, reconnect and
`open` again with the current state vector.

An update to a deleted note is not applied to it: it goes into the editor's recovered copy (one copy per
deleted note and editor; later edits, retries and other devices add to the same copy), and the answer
is `rejected` with `recovered_note_id`. If the note was restored at that very moment the id is
missing: open the note again and resend the update.

Relayed updates of one note can arrive out of commit order when two devices write at once; Yjs
applies them in any order.

Browsers: the `Origin` must be one of `CORS_ALLOWED_ORIGINS`; apps that send no `Origin` header
are not affected.

## Close codes

| Code | Meaning                                                                                                                                                                         |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1001 | The server is shutting down; reconnect and `open` again.                                                                                                                        |
| 4001 | `auth` missing within 5 seconds, or the token is invalid (forged, expired, or its session ended). Refresh the tokens and reconnect; if the refresh is refused, sign in again.   |
| 4002 | The session ended (logout, logout-all, password reset, refresh-token reuse, end of the session's lifetime): sign in again. An expired access token alone never closes a socket. |
| 4005 | Invalid or oversized frame, or a frame sent before `auth`.                                                                                                                      |
| 4006 | Rate limit exceeded, or the socket could not keep up (its send queue overflowed).                                                                                               |
| 4426 | The client version is older than the server's minimum.                                                                                                                          |

## Limits

- One frame is at most 6 MiB. One decoded update is at most 4 MiB, one note document at most
  16 MiB after compaction (over the limit: `rejected` with `too_large`, the socket stays open).
- At most 50 frames per second per socket.
- At most 100 sockets in total.
- Each socket has a bounded send queue (256 frames or 8 MiB); a client that cannot keep up is closed
  with 4006.
- Permission and the deleted/purged state are checked on every frame, and the session is validated
  on every frame (cached for 1 second; the server's session cache, told about every revocation,
  sits behind it). Logout, logout-all and password reset close the session's or the user's
  sockets at once, also those whose access token has expired.

## Order of checks for an `update`

permission (is it the user's note), then deleted, then purged. Relaying to other sockets happens
only after the update's transaction has committed.
