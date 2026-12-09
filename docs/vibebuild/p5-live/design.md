# P5 design: real-time co-editing

Status: decided autonomously (user: "continue", 2026-11-20). Inputs: ROADMAP P5; requirements R4.AC1-AC3,
R5.AC3 (live path), US12; 03-plan P5 (presence, reconnect after suspend, measured 2 s gate,
revoke mid-edit); the live socket from P3a and the shares from P4.

## What already existed
The live socket relays every committed Yjs update to every socket that has the note open, checks
permission on every frame, and (P4) denies a recipient whose share ends. Yjs merges concurrent
edits without losing text. So P5 adds presence, survival of OS suspension, and the measurements.

## Decisions
| # | Decision | Why |
|---|----------|-----|
| L1 | Presence is server-side and per person: `{"t":"presence","note","users":[{user_id,email}]}` listing everyone with the note open (the receiver included), sorted by email | R4.AC3 "who else is editing"; one entry per person, not per device |
| L2 | A socket counts as present only after its `open` synced (not when it asked), until `close_note`, `denied` or close | A refused socket must never appear, and a revoked one disappears at once |
| L3 | Presence frames are sent only while two or more people have the note open, and once when that drops to one | A note edited alone causes no traffic; the existing protocol stays unchanged for one person |
| L4 | Names in presence are emails, looked up once at socket sign-in (`Hub.SetDirectory`) | Everyone with the note open already has access to it; the email is what teams show too |
| L5 | The app drops the socket when it goes to the background and reconnects at once (no back-off) when it returns, opening the note with its current state vector | The OS freezes a backgrounded socket; waiting for a TCP timeout would lose seconds |
| L6 | While connected the app pings every 25 s; no frame within 10 s after a ping replaces the socket | A changed network or a frozen phone can leave a socket open on our side and dead on the other |
| L7 | The 2 s gate is measured twice: server side (Go test, 100 updates at typing pace) and end to end with the app's own live client against the real server (two people, a shared note) | R4.AC1 is about what people see; the server number alone hides client effects |
| L8 | Revoke mid-edit: the recipient's follow is denied and their edits refused at once; the socket stays open for their other notes | The protocol already chose "denied, socket stays" in P3a; R5.AC3 is about access, not the socket |

Out of scope: cursors and selections of others (plan: "cursors beyond presence" out).
