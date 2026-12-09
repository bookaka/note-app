# P7 design: voice dictation and commands

Status: decided autonomously (user: "làm đi", 2026-11-20). Inputs: ROADMAP P7; R6.AC1-AC5, BR9, US15;
04-design "Voice: platform recognizer, commands matched on the device"; RI9 (the OS recognizer may send
audio to Apple or Google; consent notice and ship).

## Decisions
| # | Decision | Why |
|---|----------|-----|
| V1 | Recognition by the phone's own service through `expo-speech-recognition` 58.0.1 (needs a development build); reading aloud with `expo-speech` | 04-design: no separate speech service; no server data |
| V2 | Before the first use a notice says the phone's speech service (Google/Apple) may send the audio to that company; nothing starts until the user agrees (setting `voiceConsent`) | RI9 |
| V3 | The microphone permission is requested at the first use only (after consent); denied: a message with "Open settings", and every other feature keeps working | BR9, R6.AC3 |
| V4 | The language is the app's language: vi-VN or en-US | R6.AC5 |
| V5 | Offline: a `network` error is retried once with on-device recognition when the phone has it; otherwise "voice needs a network for this language" | R6.AC4: "works offline or says clearly it needs a network" |
| V6 | Dictation inserts the final phrase at the cursor as typed text (existing `insertText` bridge command); the words heard so far are shown while listening | R6.AC1 |
| V7 | Commands, matched on the device without diacritics, in both languages: create ("tạo ghi chú mới …", "new note …"), find ("tìm …", "find/search …"), read aloud ("đọc ghi chú …", "read note …"). Anything else gets examples | R6.AC2 "this set only" |
| V8 | Read aloud speaks the title and the plain text in pieces of at most 3000 characters (Android limit ~4000), at sentence ends | Long notes |
| V9 | All voice logic is behind small interfaces (`Recognizer`), so the flow is unit-tested in Node; the Expo adapter is thin | No phone in this run |
