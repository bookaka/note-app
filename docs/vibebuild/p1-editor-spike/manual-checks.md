# Manual checks (P1 spike)
Filled in as the tasks run. Evidence only: no real data. Phone checks need you; emulator checks are run by Claude through adb where possible.

## Environment
- PC: Windows 11, Node 25.9.0 (profile says 22 LTS; no tool has failed because of it so far), pnpm 12.16.1 (hoisted linker).
- Emulator: Medium_Phone_API_37.0, Android 17 (API 37), Android System WebView 145.0.7632.218, Expo Go 58.0.5.
- Phone: one real Android phone (model and WebView version to be recorded at the first phone check).
- App runs in Expo Go (development build blocked by the Windows 260-character path limit, see 05-tasks.md T8-I2).

## How to run
1. On the PC: `pnpm --filter @note/mobile start` (Expo Go, Metro on port 8081).
2. Emulator: press `a` in the terminal, or `pnpm --filter @note/mobile android`.
3. Phone: same Wi-Fi as the PC, install Expo Go, scan the QR code or open `exp://<PC LAN address>:8081`.

## T9/T10: editor on the emulator (Claude, driven through adb; 2026-11-04)
| Check | AC | Result | Notes |
|-------|----|--------|-------|
| Editor shows, status "editor ready" | FR2 | PASS | after fixing a startup message race |
| Type plain text (adb `input text`) | FR2 | PASS | edits reach the app (counter) |
| Heading (H2), bold, italic | FR2.AC1 | PASS | rendered as expected |
| Bullet list, checkbox list | FR2.AC1 | PASS | checkboxes shown (not tapped) |
| Insert image (data URI SVG with "Hình mẫu") | FR2.AC2 | PASS | Vietnamese text in the image renders |
| 100k fixture: 105,939 chars | FR2.AC3 | PASS | inserted in 255 ms; typing right after works |
| Survive reload | FR2.AC1, AC2 | NOT RUN | needs persistence (T11) |
| Vietnamese typing with Telex/VNI | FR2.AC4 | NOT RUN | needs you on the phone (adb cannot compose Vietnamese) |
| Everything above on the real phone | FR2 | NOT RUN | phone not connected (T8-I4) |

## T11/T12: persistence and sync on the emulator (Claude, through adb; 2026-11-04)
Dev server: `DEV_SERVER_HOST=192.168.10.18 pnpm --filter @note/server dev` (ws://192.168.10.18:4455/doc/spike).
| Check | AC | Result | Notes |
|-------|----|--------|-------|
| App connects to the dev server | FR3 | PASS | status "sync: online" |
| Type heading + text, force-stop the app, relaunch | FR3.AC3 | PASS | content restored (29 chars) |
| Switch "online" off, type "ONLY OFFLINE EDIT", force-stop, relaunch | FR3.AC3 | PASS | text restored from local storage (46 chars), app reconnected by itself |
| Offline edit reached the server after reconnect | FR3.AC2 | PASS | a separate scripted client read: heading, "van ban giu lai", "ONLY OFFLINE EDIT" |
| Two real app instances edit the same paragraph online | FR3.AC1 | NOT RUN | needs the phone as second instance |
| Two real app instances edit offline, then reconnect | FR3.AC2 | NOT RUN | needs the phone as second instance |
| Same on the phone: kill while offline, reopen | FR3.AC3 | NOT RUN | needs you |

## T8: app opens
| Device | Result | Date | Notes |
|--------|--------|------|-------|
| Emulator (Expo Go) | PASS: shows "Note spike: build OK" | 2026-11-04 | screenshot taken with adb |
| Phone (Expo Go) | NOT RUN | | needs you (T8-I4) |
