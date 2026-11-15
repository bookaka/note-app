# Tasks: P1 Foundation and editor spike
Inputs: 01-requirements.md v1, 04-design.md v1, 03-plan.md v1. Version 1. `vb-build` adds a task record and any `> DEVIATION:` lines under each task (protocol section 10).
Manual checks on the phone and emulator need you to run them; the app and the step lists are prepared by the tasks. This is not a decision, but `vb-build` will pause at those steps and ask you for the results.

- [x] **T1. Create the workspace root and three package skeletons**
  - Serves: FR1.AC1, FR1.AC4
  - Files: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `.gitignore`, `.env.example`, `apps/mobile/package.json`, `apps/server/package.json`, `packages/shared/package.json`
  - Test first: command check: after install, the workspace lists apps/mobile, apps/server and packages/shared.
  - Done when: one install command succeeds and lists the three packages; `.env.example` has names only; `.gitignore` ignores `.env*` except `.env.example`.
  - Depends on: none
  - Risks / watch-outs: package versions unverified (RI9): record the versions chosen. Needs decision: none.
  - > RESOLVED: environment: pnpm was missing; installed globally with npm (user chose). Node is 25.9.0, not 22 LTS; user chose to try it and switch only if tools break.
  - Record: tests=skipped (config only; command check used: before the files `pnpm -r list` printed nothing, after install it lists note, @note/mobile, @note/server, @note/shared) review=n/a blocking=0 rounds=0 deviations=0 approval=auto
  - Versions: pnpm 12.16.1, Node 25.9.0, npm 11.12.1. No dependencies yet.
- [x] **T2. Add lint, format, typecheck and test commands across the workspace**
  - Serves: FR1.AC2
  - Files: root ESLint and Prettier config, root scripts in `package.json`, vitest config, `packages/shared/src/index.ts`, `packages/shared/src/index.test.ts`
  - Test first: a trivial test in `packages/shared` that fails until the module exists.
  - Done when: lint, typecheck and test commands pass for the whole workspace.
  - Depends on: T1
  - Risks / watch-outs: tool config clashes with Expo's TypeScript setup; keep the config simple. Needs decision: none.
  - > DEVIATION: other: also created `tsconfig.json`, `.prettierignore` (not listed in Files) because typecheck and format need them; same behavior as designed.
  - > DEVIATION: other: TypeScript pinned to 6.0.3, not the latest 7.0.2, because typescript-eslint 8.72.1 supports TypeScript `>=4.8.4 <6.1.0` and crashed on 7.0. Expo may constrain TypeScript again in T8 (RI9).
  - Record: tests=pass review=n/a blocking=0 rounds=0 deviations=2 approval=auto
  - Evidence: `pnpm test` 1 passed (first run failed for the right reason: module missing). `pnpm typecheck` clean. `pnpm lint` (eslint + prettier) clean. Negative check: a planted file with a type error, an unused variable and an empty catch made typecheck fail with TS2322 and eslint report 4 errors; file removed afterwards. Versions: eslint 10.14.0, prettier 3.9.10, typescript 6.0.3, typescript-eslint 8.72.1, vitest 5.0.5.
- [x] **T3. Write the local secret scan and its tests**
  - Serves: FR1.AC3, FR1.AC4 (BR11)
  - Files: `scripts/secret-scan.mjs`, `scripts/secret-scan.test.ts`
  - Test first: tests that a temp tree with a planted fake key block or token fails the scan, a clean tree passes, and a stray `.env` file fails while `.env.example` passes.
  - Done when: the tests pass and the scan passes on the real tree.
  - Depends on: T1, T2
  - Risks / watch-outs: the scan is minimal and will miss real secrets (RI7); say so in the file header. Needs decision: none.
  - > DEVIATION: other: also changed `tsconfig.json` (allowJs/checkJs, node types), `eslint.config.js` (node globals) and `package.json` (script `secret-scan`, dev dependencies `@types/node`, `globals`) so the `.mjs` script is type-checked and linted; same behavior as designed.
  - Record: tests=pass review=n/a blocking=0 rounds=0 deviations=1 approval=auto
  - Evidence: `pnpm test` 8 passed in 2 files (first run failed: module missing). `pnpm typecheck` clean, `pnpm lint` clean. `pnpm secret-scan` on the real tree: "no findings". Negative CLI check: a temp directory with a planted fake AWS-style key made the scan print `x.txt:1 aws-access-key` (value not shown) and exit 1. Versions: @types/node 26.6.6, globals 17.14.0. The scan header states it is minimal (RI7).
- [x] **T4. Write the CI workflow**
  - Serves: FR1.AC3
  - Files: `.github/workflows/ci.yml`
  - Test first: a check that the workflow only calls scripts that exist (read the file and run each named command locally).
  - Done when: every command in the workflow runs and passes locally; CI itself is marked unproven because there is no repository (RI8, decided).
  - Depends on: T2, T3
  - Risks / watch-outs: cannot be proven in a real CI run. Needs decision: none.
  - > DEVIATION: tests: added `scripts/ci-workflow.test.ts` (not listed in Files) as the automated form of the "test first" check.
  - Record: tests=pass review=n/a blocking=0 rounds=0 deviations=1 approval=auto
  - Evidence: `scripts/ci-workflow.test.ts` failed 3/3 before the workflow existed, then passed (11 tests total pass). Every command in the workflow ran locally and passed: `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm secret-scan`. CI itself is UNPROVEN: no repository or remote (RI8); action versions (`actions/checkout@v4`, `actions/setup-node@v4`, `pnpm/action-setup@v4`) are unverified. Local Node is 25.9.0 while CI pins Node 22.
- [x] **T5. Define bridge and server message types with validation**
  - Serves: FR2, FR3, FR4 (plumbing)
  - Files: `packages/shared/src/bridge.ts`, `packages/shared/src/bridge.test.ts`, `packages/shared/src/doc-schema.ts`
  - Test first: tests that valid messages pass and malformed or oversized messages are rejected.
  - Done when: tests pass; the document schema is labelled provisional.
  - Depends on: T2
  - Risks / watch-outs: message shapes may change when the editor is chosen; keep them small. Needs decision: none.
  - > DEVIATION: design: the dev server protocol is two simple messages (`sv` = state vector, `update`) with base64 payloads, not the y-protocols sync format named in the design as "to verify". Same external behavior for the spike.
  - > DEVIATION: other: `packages/shared/src/index.ts` now re-exports `bridge` and `doc-schema`; `SPIKE_SCHEMA_VERSION` moved into `doc-schema.ts` (not listed in Files).
  - Record: tests=pass review=n/a blocking=0 rounds=0 deviations=2 approval=auto
  - Evidence: first run failed (`Cannot find module './bridge'`), then `pnpm test` 18 passed in 4 files; typecheck, lint and secret-scan clean. Tests cover valid messages, non-objects, unknown types, wrong payload shapes, invalid base64, oversized payloads and text.
- [x] **T6. Build the throwaway dev sync server**
  - Serves: FR3.AC1 (BR7)
  - Files: `apps/server/src/index.ts`, `apps/server/test/online-merge.test.ts`
  - Test first: two Yjs clients over real sockets edit the same paragraph at once and converge on identical text containing both edits.
  - Done when: the test passes; the server listens on the local network only, has no auth, and says so in its startup message.
  - Depends on: T2, T5
  - Risks / watch-outs: unauthenticated server (RI10, PB2): label it throwaway; y-protocols details unverified (RI9). Needs decision: none.
  - > DEVIATION: other: also created `apps/server/src/main.ts` (start script with port validation and a warning for non-private hosts) and set `type: module`, `main`/`types` in the shared package.json; changed `apps/server/package.json` (dependencies yjs 13.6.x, ws 8.22.x, tsx 4.23.x, @types/ws). Same behavior as designed.
  - > ISSUE: T6-I1: pnpm skipped esbuild's install script (a pnpm safety default) when adding tsx. tsx works without it (the dev server started). Not approved by me; if a later tool needs it, ask the user. Status: resolved for now.
  - Record: tests=pass review=blocking rounds=1 (fixed, 0 blocking left) blocking=0 deviations=1 approval=auto
  - Review round 1 (vb-reviewer): 1 blocking finding, verified true: a message over the size limit raised an unhandled `RangeError` (`WS_ERR_UNSUPPORTED_MESSAGE_LENGTH`) that would have crashed the server. Fixed with a per-socket `error` handler and a server error handler; test added that sends an over-limit message and then checks a normal client still syncs (it showed the unhandled error before the fix and none after). Also done from the non-blocking list: the FR3.AC1 test now seeds a paragraph and checks the exact merged text after edits at different offsets; `main.ts` validates the port and warns on non-private hosts. Not done (accepted for a throwaway server, to list in the P3a hardening notes in the report): rooms are never freed, no connection cap or backpressure check, garbage-but-valid-base64 updates may be partially applied, no authentication.
  - Evidence: `pnpm test` 24 passed in 5 files; typecheck, lint and secret-scan clean; `DEV_SERVER_PORT=abc` exits with a clear message; `pnpm dev` starts and prints the throwaway warning.
- [x] **T7. Build the sync client with reconnect and offline merge**
  - Serves: FR3.AC2, FR3.AC4 (BR7)
  - Files: `apps/mobile/src/sync-client.ts`, `apps/mobile/src/sync-client.test.ts`
  - Test first: tests for two clients offline that each edit then reconnect and converge; for a server that is down at reconnect and comes back with no edit lost.
  - Done when: the tests pass against the T6 server.
  - Depends on: T6
  - Risks / watch-outs: backoff timing makes tests flaky; use controllable timers. Needs decision: none.
  - > DEVIATION: other: added `packages/shared/src/base64.ts` (+ test) and `packages/shared/src/index.ts` export, because React Native has no `Buffer`; the client uses these helpers. Added workspace dependencies (`@note/shared`, `yjs`; dev: `ws`, `@note/server`) to `apps/mobile/package.json` and `main`/`types` to `apps/server/package.json`. Same behavior as designed.
  - Record: tests=pass review=pass blocking=0 rounds=1 deviations=1 approval=auto
  - Review round 1 (vb-reviewer): no blocking findings. Done from the non-blocking list, each with a failing test first: `goOffline()` after `stop()` no longer overwrites the "stopped" status; the backoff is reset only after the server sends a valid message, so a server that accepts and drops at once is retried with growing delays (test showed flat delays before the fix); the "nothing listening" tests now use a just-closed port instead of port 1. Not done (listed for the report): a payload over the server's size limit would be retried in a loop (no data lost locally); non-string message data is dropped silently; cosmetic status "retrying" after goOffline/goOnline; the base64 helper is fine for a spike but allocates many small strings for large updates.
  - Evidence: `pnpm test` 34 passed in 7 files, run five times in a row with no failure (TR2 flakiness watch); typecheck, lint and secret-scan clean. Tests prove: two clients offline edit different offsets and merge to the exact text "The quick brown fox high jumps"; both edit the same spot and keep both edits; a client retries while the server is down (at least 3 attempts), loses no edit when the server returns empty, and a fresh client then receives the text; stop() ends retries.
- [x] **T8. Get an Expo development build running on the phone and the emulator**
  - Serves: FR2, FR3, FR4 (setup)
  - Files: `apps/mobile/app.json`, `apps/mobile/app/_layout.tsx`, `apps/mobile/app/index.tsx` (blank screen), build notes in `docs/vibebuild/p1-editor-spike/manual-checks.md`
  - Test first: manual: the app installs and opens on the phone and on the emulator.
  - Done when: both show the blank screen; Android WebView versions are recorded (RI1).
  - Depends on: T1
  - Risks / watch-outs: a development build needs Android Studio and SDK on the PC (RI3); stop and ask if blocked more than a day. Needs decision: none (needs your PC and phone set up).
  - > RESOLVED: RI3/T8-I2: the development build could not be compiled on this PC (see ISSUE below). The user chose "Use Expo Go for now" on 2026-11-04.
  - > DEVIATION: design: the app runs in Expo Go, not in a development build (large deviation, approved by the user as a decision). Consequence: `expo-speech-recognition` (dictation, T13) cannot run in Expo Go, so FR4 stays untestable until a development build works. Package scripts now use `expo start --go`; `expo-dev-client` is still installed but not used.
  - > DEVIATION: other: pnpm uses the hoisted linker (`nodeLinker: hoisted` in `pnpm-workspace.yaml`) for React Native tooling and shorter paths; added `apps/mobile/tsconfig.json`, `app.json` plugins (`expo-router`, `expo-build-properties` with cleartext traffic allowed for the dev server), root `typecheck` now also runs the mobile project.
  - > ISSUE: T8-I2: the Android development build fails to compile on Windows because of the 260-character path limit (long paths are off on this PC): `react-native-screens`/`worklets` prefab files (258 chars) and then the app's own autolinked codegen object path (about 330 chars, "Filename longer than 260 characters" from the old ninja in Android SDK CMake 3.22.1). Moving the project to a shorter folder saves only about 25 characters. Options left for later: enable Windows long paths (admin) plus a newer CMake/ninja from the SDK, or an EAS cloud build. Status: open (blocks FR4/T13 only).
  - > ISSUE: T8-I3: the first background Gradle run took 3h 41m and failed to download the `spotless` plugin (network), a transient failure that did not repeat. Status: resolved. An earlier run was also stopped by the system for low memory; I did not restart it on my own.
  - > ISSUE: T8-I4 (open, needs you): the phone check is not done. The phone was not connected. To finish it: connect the phone to the same Wi-Fi as the PC, install Expo Go from the Play Store, and open `exp://192.168.10.18:8081` (the dev server prints a QR code when run with `pnpm --filter @note/mobile start`). Expected: the same "Note spike: build OK" screen.
  - Record: tests=skipped (config and manual check) review=n/a blocking=0 rounds=0 deviations=2 approval=auto
  - Evidence (emulator only): `pnpm test` 34 passed, lint and secret-scan clean after the reinstall; `expo start --go --android` bundled `expo-router/entry` (1278 modules) and the emulator screenshot shows the text "Note spike: build OK". Emulator: Medium_Phone_API_37.0, Android 17 (API 37), Android System WebView 145.0.7632.218 (RI1), Expo Go 58.0.5. Versions installed: expo ~58.0.22, react 19.3.0, react-native 0.88.1, react-native-webview 14.0.1, expo-router ~58.0.29. Phone: not tested yet (T8-I4).
- [x] **T9. Add editor A in a web view with the bridge**
  - Serves: FR2.AC1, FR2.AC2
  - Files: `apps/mobile/editor-web/` (editor bundle), `apps/mobile/src/editor-bridge.ts`, `apps/mobile/app/index.tsx`, `apps/mobile/src/editor-model.test.ts`
  - Test first: a unit test that headings, bold, italic, lists and checkboxes survive a save-and-load round trip of the document.
  - Done when: the test passes; on the phone the editor shows, formatting and an image can be added and survive a reload.
  - Depends on: T5, T8
  - Risks / watch-outs: bundling the web editor into the app is unverified (RI2); library choice and licence (RI9). Needs decision: none.
  - > RESOLVED: RI2: the web editor is bundled with esbuild into one HTML string (`apps/mobile/src/editor-html.generated.ts`, 524 KB, built by `pnpm build:editor`) that the app loads with `source={{ html }}`. Works in Expo Go.
  - > DEVIATION: other: extra files not listed: `apps/mobile/editor-web/extensions.ts`, `index.html`, `tsconfig.json`, `scripts/build-editor.mjs`, `apps/mobile/src/editor-bridge.test.ts`, the generated bundle (ignored by lint and prettier), root `tsconfig.json`/`eslint.config.js`/`.prettierignore`/`package.json` changes. The 100,000-character fixture is generated in the page (button "100k"), not stored in `apps/mobile/fixtures/`.
  - > DEVIATION: other: added three small pieces the emulator test showed were needed: (1) an error forwarder (`ERROR_FORWARDER` in `app/index.tsx`) that shows page script errors in the status line (it found a `btoa` crash on Vietnamese text in my sample image); (2) `window.__announce`, called from the web view's `onLoadEnd`, because the page's first "ready" message was lost before the app listened; (3) a `visualViewport` fit in `main.ts`, because Android's keyboard shrinks and pans only the visual viewport and pushed the toolbar out of view.
  - > ISSUE: T9-I1: `react-native-webview` 14.0.1 declares `WebView<P = undefined>`, which makes its props type `never` under strict TypeScript; worked around with an explicit `WebView<unknown>`. Status: resolved (library typing bug, noted for the report).
  - > ISSUE: T9-I2 (open, needs you): the "survives a reload" part of FR2.AC1/AC2 needs persistence (T11), and the phone check is not done (T8-I4). Emulator results are in `manual-checks.md`.
  - Record: tests=pass review=n/a blocking=0 rounds=0 deviations=2 approval=auto (review skipped: the reviewer agent type was not available in this session; the bridge has unit tests and the editor was exercised on the emulator)
  - Evidence: `pnpm test` 43 passed in 9 files (the model round-trip test failed first because the extensions module was missing; the bridge test failed first, then found that prettier had removed a needed backslash and that my first fix did not escape U+2028, both fixed); typecheck, lint and secret-scan clean. Model tests: headings, bold, italic, bullet and ordered lists, checkboxes (checked state kept), an image source, and Vietnamese text survive a save to a Yjs document, an encoded update and a load; a note of about 100,000 characters round-trips in under 5 s. On the emulator (Android 17, WebView 145.0.7632.218, Expo Go 58.0.5): editor shows "editor ready"; typed text, H2, bold, italic, bullet list, checkbox list and the sample image (with "Hình mẫu") all work; "100k" inserts 105,939 characters in 255 ms and typing afterwards works at once; local edits reach the app (counter 5 for "hello", 67 after the session).
- [ ] **T10. Run the day-one unknowns on the phone and decide whether to switch to editor B**
  - Serves: FR2.AC3, FR2.AC4 (and FR2.AC1, AC2 on the device)
  - Files: `docs/vibebuild/p1-editor-spike/manual-checks.md` (steps and result table), a 100,000-character fixture in `apps/mobile/fixtures/`
  - Test first: write the step list and expected results, then run it.
  - Done when: results for Vietnamese Telex and VNI typing, the 100,000-character note, and formatting plus image after reload are recorded; a written call is made: stay on A, or switch to B (T14).
  - Depends on: T9
  - Risks / watch-outs: Vietnamese composing input (RI4) is the main risk. You run these checks. Needs decision: none.
  - Status: NOT RUN on the phone. The user will do the phone tests later and asked to continue with the other tasks. Emulator results for formatting, image and 100k are in `manual-checks.md`; Telex/VNI typing (FR2.AC4) has no evidence yet. No call is made on stay-on-A versus B.
- [x] **T11. Persist the Yjs state so a killed app keeps its edits**
  - Serves: FR3.AC3
  - Files: `apps/mobile/src/persistence.ts`, `apps/mobile/src/persistence.test.ts`
  - Test first: a test with fake storage: save state, discard the editor, restore, and the text is identical.
  - Done when: the test passes and the manual kill-and-reopen check is recorded.
  - Depends on: T9
  - Risks / watch-outs: storage choice (RI6): pick the simplest that survives a kill. Needs decision: none.
  - > RESOLVED: RI6: the state is stored with AsyncStorage (`@react-native-async-storage/async-storage` 2.2.0, included in Expo Go) as one base64 string per note. Simplest option that survives a kill; its size limits (about 6 MB total on Android by default) and the lack of transactions are known limits for the report, and P2 designs the real store.
  - > DEVIATION: design: the persistence lives in `apps/mobile/src/doc-host.ts` (+ `doc-host.test.ts`), a `DocHost` class that owns an app-side mirror of the Yjs document between the web view, persistence and the sync client, instead of a bare `persistence.ts`. Same behavior; matches the architecture rule that the app layer owns persistence and sync.
  - > DEVIATION: other: added `apps/mobile/metro.config.js`, `apps/mobile/shims/isomorphic-webcrypto.js` (+ test) and `expo-crypto`, because Yjs's helper library `lib0` requires the missing package `isomorphic-webcrypto` on React Native and Metro failed with a 500 error. The shim uses `expo-crypto`'s secure random and only falls back to `Math.random` (insecure) outside the app; the product must not keep that fallback.
  - Record: tests=pass review=n/a blocking=0 rounds=0 deviations=2 approval=auto (review skipped: the reviewer agent type was not available)
  - Evidence: `pnpm test` 57 passed in 11 files (DocHost tests failed first: module missing; then 11 pass: restore after a simulated kill, answer to every `ready`, one write per debounce window, flush, corrupted stored state ignored with a warning, write failure keeps working in memory, no echo of web view edits, network changes forwarded to the web view, stop flushes). Emulator: typed a heading and a line, force-stopped the app, relaunched: both came back (29 chars). Offline test: the "online" switch off (sync: offline), typed "ONLY OFFLINE EDIT" (17 edits that exist only on the device), force-stopped, relaunched: the text came back (46 chars) from local storage, and the app reconnected on its own. Typecheck, lint and secret-scan clean.
- [ ] **T12. Connect the editor to the sync client and run the two-instance merge on real app instances**
  - Serves: FR3.AC1, FR3.AC2, FR3.AC3
  - Files: `apps/mobile/src/editor-bridge.ts`, `apps/mobile/app/index.tsx`, `docs/vibebuild/p1-editor-spike/manual-checks.md`
  - Test first: write the manual steps: phone and emulator, same paragraph online; both offline then reconnect; kill and reopen offline.
  - Done when: the results are recorded and both instances show identical text with both edits.
  - Depends on: T6, T7, T9, T11
  - Risks / watch-outs: local network between PC, phone and emulator may block the connection; the dev server address must be set per device. You run these checks. Needs decision: none.
  - Status: wiring done, two-real-instance check NOT done (task stays open). The app screen now runs `DocHost` + `SyncClient` against the dev server, with an "online" switch and an editable server URL (default: the PC address Expo Go connected to, port 4455). Verified so far: emulator app connects ("sync: online") and its edits reach the server and a separate scripted client (see `manual-checks.md`). Still needs: the real phone as the second instance (T8-I4) for the same-paragraph and both-offline-then-reconnect tests (FR3.AC1, AC2), and the kill-offline test on the phone.
  - > ISSUE: T12-I1 (open, needs you): the dev server must listen on the PC's LAN address for the phone to reach it: `DEV_SERVER_HOST=192.168.10.18 pnpm --filter @note/server dev` (a private address; the server prints a warning for public ones). Windows Firewall may ask to allow Node on private networks: allow private networks only.
- [ ] **T13. Add dictation into the editor**
  - Serves: FR4.AC1, FR4.AC2, FR4.AC3
  - Files: `apps/mobile/src/dictation.ts`, `apps/mobile/editor-web/` (insert-at-cursor command), `apps/mobile/src/dictation.test.ts`
  - Test first: a unit test that an insert-text command puts text at the cursor without overwriting existing text.
  - Done when: the test passes and English and Vietnamese dictation and the permission-denied case are recorded on the phone.
  - Depends on: T9
  - Risks / watch-outs: insertion may only append (RI5); the speech module may need the development build (RI3). You run the dictation checks. Needs decision: none.
  - Status: PARTIAL (task stays open). Done and tested: insert-at-cursor (`editor-web/insert-text.ts`, plain text, never HTML, existing text kept, a phrase stays in one paragraph), `src/dictation.ts` (transcript to bridge command, permission notices), `src/dictation.test.ts` (9 tests). `pnpm test` 66 passed in 12 files; typecheck, lint, secret-scan clean; editor bundle rebuilt. NOT done: the speech module (`expo-speech-recognition`) is not installed because it needs a development build (T8-I2), so English/Vietnamese dictation and the permission-denied case on the phone (FR4.AC1-AC3) are untested. RI5 is answered for the web view side: insertion happens at the cursor, not only at the end (unit test), but not yet seen with a real dictation result.
  - > ISSUE: T13-I1 (open): FR4 dictation needs a development build; decide long paths (admin) or EAS cloud build before P3.
- [ ] **T14. (Conditional) Switch the bridge to editor B**
  - Serves: FR2.AC1-AC4
  - Files: `apps/mobile/editor-web-b/`, `apps/mobile/src/editor-bridge.ts`
  - Test first: the same round-trip test as T9 against editor B.
  - Done when: T10's checks are repeated with B and recorded. Skipped if T10 says stay on A.
  - Depends on: T10
  - Risks / watch-outs: if B also fails, no-go: stop and ask the user (PB3). Needs decision: none unless it fails.
  - Status: NOT STARTED, on purpose. It only runs if T10 finds A failing on the phone, and the user postponed the phone checks. Editor A stays the working choice until then.
- [ ] **T15. Write the go/no-go report**
  - Serves: FR5.AC1, FR5.AC2, FR5.AC3 (PB3, PB4)
  - Files: `docs/vibebuild/p1-editor-spike/go-no-go.md`
  - Test first: a checklist in the file of what must be covered (FR2, FR3, FR4 evidence, measured facts, iOS unproven, what to delete from the spike).
  - Done when: the report states go, conditional go or no-go with evidence; on no-go or conditional go the run stops and asks you.
  - Depends on: T4, T10, T12, T13 (and T14 if used)
  - Risks / watch-outs: do not claim iOS or CI as proven. Needs decision: none.
  - Status: report written as `go-no-go.md` with the verdict CONDITIONAL GO (evidence incomplete). The task stays open until the phone checks and dictation are recorded; per PB3 the run stops and asks the user.

## Coverage table
| Requirement / AC | Tasks |
|------------------|-------|
| FR1.AC1 | T1 |
| FR1.AC2 | T2 |
| FR1.AC3 | T3, T4 |
| FR1.AC4 | T1, T3 |
| FR2.AC1 | T9, T10, T14 |
| FR2.AC2 | T9, T10, T14 |
| FR2.AC3 | T10, T14 |
| FR2.AC4 | T10, T14 |
| FR3.AC1 | T6, T12 |
| FR3.AC2 | T7, T12 |
| FR3.AC3 | T11, T12 |
| FR3.AC4 | T7 |
| FR4.AC1 | T13 |
| FR4.AC2 | T13 |
| FR4.AC3 | T13 |
| FR5.AC1 | T15 |
| FR5.AC2 | T15 |
| FR5.AC3 | T15 |
| FR1 to FR5 (every requirement) | covered above |
Project mapping: FR1 serves R7.AC2 (CI part); FR2 serves R1.AC4, R1.AC6 (spot check); FR3 serves R3.AC3, R4.AC2; FR4 serves R6.AC1.

## Risk and issue register
| ID | Risk or issue | Tasks | Status |
|----|---------------|-------|--------|
| RI1 | Android WebView versions differ | T8, T10 | open |
| RI2 | Bundling the web editor into the app | T9 | open |
| RI3 | Development build needs the Android SDK | T8, T13 | open |
| RI4 | Vietnamese composing input in the web view | T10, T14 | open |
| RI5 | Dictation may only append | T13 | open |
| RI6 | Where the Yjs state is stored | T11 | open |
| RI7 | Minimal own secret scan | T3 | open (accepted for the spike, replaced in P3a) |
| RI8 | No git repository, CI unproven | T4, T15 | resolved (decided 2026-11-03) |
| RI9 | Library versions, licences and Yjs support unverified | T1, T6, T8, T9 | open |
| RI10 | Spike code and unauthenticated dev server persist beyond P1 | T6, T15 | open |
| TR1 | Local network blocks phone/emulator to PC connection | T12 | open |
| TR2 | Flaky reconnect tests from timing | T7 | open |

Open decisions at this gate: none. Items marked open are risks to watch, not decisions.
