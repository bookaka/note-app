# P7 progress ledger

Spec: docs/vibebuild/p7-voice/design.md. Inline, autonomous. No git commits. No server changes.

## Tasks
| # | Task | State |
|---|------|-------|
| 1 | Dependencies: `expo-speech` ~58.0.4, `expo-speech-recognition` 58.0.1 (plugin with microphone and speech permission texts; Android speech service packages) | done |
| 2 | `src/voice/commands.ts`: create / find / read in vi and en, diacritics- and punctuation-insensitive | done |
| 3 | `src/voice/voice.ts`: consent → permission at first use → listen in the app language → on-device retry offline → outcomes; `speechChunks` | done |
| 4 | `src/voice/expo-voice.ts`: recognizer adapter (unavailable when the module is missing, e.g. Expo Go), read aloud | done |
| 5 | `src/voice/use-voice.tsx`: one controller, consent dialog, messages (denied with Open settings, needs network, nothing heard, unavailable) | done |
| 6 | Note screen: 🎤 dictation in the header, words heard shown, "Read aloud" / "Stop reading", read on open (`?read=1`) | done |
| 7 | Home screen: 🎤 voice command button (create → open, find → search box, read → open and read) | done |
| 8 | vi/en texts; P1's unused hard-coded English permission notice removed | done |

## Evidence
- `pnpm test` 320 passed (17 new: command parsing incl. "not fooled" cases, the voice flow with a fake
  recognizer incl. consent before anything starts, permission asked only once, denied, offline retry,
  partial results, cancel, busy; speech chunking); typecheck, lint, secret scan clean.
- `expo config --type prebuild` resolves with the new plugins: Android RECORD_AUDIO; iOS microphone
  and speech recognition usage texts.

## Not verified (needs a development build on a phone)
- Recognition quality in Vietnamese and English (R6.AC5), on-device availability per phone, the
  permission dialogs, read-aloud voices, and the exact wording of the consent notice with the user.
- The plan's "to verify in this phase" item on what the OS vendor does with audio: stated
  conservatively in the notice ("may send the audio"), not verified per vendor.
