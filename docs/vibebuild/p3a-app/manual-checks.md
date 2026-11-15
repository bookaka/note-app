# Manual checks (P3a-app sign-in and sync)
Evidence only: test accounts and test notes, no real data. Run by Claude on 2026-11-15.

## Environment
- PC: Windows 11, Node 25.9.0, Go 1.26, Docker 29. Emulator: Medium_Phone_API_37.0 (Android 17), Expo Go for SDK 58, Metro `CI=1 npx expo start --go --port 8081 --clear`, `adb reverse` for 8081 and 8090.
- Server: the P3a-app API built from this tree, on 127.0.0.1:8090, its own throwaway database, a random `JWT_SIGNING_KEY` and a random account password kept in the session scratchpad (all removed afterwards). The user's running dev compose stack was not touched (rebuilding it would migrate the user's dev database).
- A second "device" was the app's own sync engine in Node (the e2e harness) on the same account.

## Emulator
| Check | Result | Notes |
|-------|--------|-------|
| The app opens on its P2 data after the update (local schema v1 → v2 migrated on a real device) | PASS | |
| "Today" / "Yesterday" in Vietnamese (time-zone aware formatting on Hermes) | PASS | |
| Drawer account line "Chưa đăng nhập" → Settings → "Đăng nhập" | PASS | |
| Sign-in with email and password against the real server (development build, server address field) | PASS | the field first showed the production placeholder: fixed (`chooseServerUrl`, tested) |
| Upload dialog after sign-in: "Tải 5 ghi chú lên tài khoản này?" → "Tải lên" | PASS | |
| Drawer after the upload: "phone@example.test · Đã đồng bộ" | PASS | |
| The 100k note's body reached the server (115,907 characters read back by the Node device) | PASS | |
| A note made on the Node device ("Từ máy tính (node)") shows on the emulator | PASS | |
| Settings: "Cảnh báo đồng bộ" lists refused changes in Vietnamese | PASS | it showed three refusals: two bugs, both fixed (below) |
| Sign-out: back to the guest space, account data wiped | PASS | |

## Bugs the checks found (fixed, each with a test that failed first)
- Every write was refused by the real server (400): the outbox's idempotency keys were 80 characters, over the API's 64. Found by the first `pnpm sync:e2e` run (the in-memory fake did not check; it does now).
- Guest history "create folder → delete it with its branch → restore" sent only the restores (404) and the notes' creates were refused: the merge dropped the creates at the delete. A delete of an unsent item is now held until a restore cancels it.
- A create refused because its folder was binned elsewhere was dropped and the note stayed on the device only; it is now created at the top level.

## Not run (need the user)
| Check | Why |
|-------|-----|
| The same flow on the user's phone, and Vietnamese typing with Telex/VNI | needs the phone and the user |
| `pnpm api:up` (the user's compose stack) with `JWT_SIGNING_KEY` set | the stack must be rebuilt by the user; it migrates the dev database |
| Airplane mode on the emulator, change password and sign out everywhere in the UI | covered by `pnpm sync:e2e` with real devices in Node (offline, change password, logout-all) |
