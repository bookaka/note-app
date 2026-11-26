# P13 - Web version

Status: built and checked in a browser with local data. Sign-in and sync use the app's code and were
not run against the live server from the browser. Not committed.

## Design
- **One codebase for the logic.** The web app (`apps/web`) imports the app's store, sync, task and
  i18n code from `apps/mobile/src` instead of copying it. Only what touches the phone is swapped at
  bundle time (`scripts/build-web.mjs`): `react-native` (AppState, Platform), `expo-localization`
  and `store/open.ts` have browser versions in `apps/web/src/shims`.
- **Database.** The store keeps its synchronous `Db` interface and its SQL. In the browser it runs on
  SQLite compiled to WebAssembly (`@sqlite.org/sqlite-wasm`), in memory, and the database image is
  saved to IndexedDB about 1.5 s after a change and when the page is hidden (`src/sqlite-db.ts`,
  `src/storage.ts`). A test runs the whole store on it and reloads it from a saved image.
- **Editor.** The same bundle as the app's web view (`editor-html.generated.ts`) runs in a
  sandboxed iframe (`sandbox="allow-scripts"`, no same-origin: note content cannot reach the page's
  storage or tokens). Messages travel by `postMessage` (`FrameBridge`), and `DocHost` is unchanged.
- **Session.** `SessionManager` with the refresh token in `localStorage` (the access token stays
  in memory). A refresh token in web storage can be read by any script of the page; the page loads
  no third-party scripts, and the editor runs in the sandbox above. A cookie-based session would
  need server changes and is a later option.
- **Server.** Nothing new: the same API and live socket. The browser origin must be in
  `CORS_ALLOWED_ORIGINS`. The client says `X-Client-Platform: web`.

## What works
- **Public page** (signed out): landing with a hero and an app preview, six features, how it works,
  a call to sign in, Vietnamese / English switch. `#/login` is the sign-in page. Accounts come by
  invitation (the server has no public sign-up), so the page says so.
- **After sign-in**, the app, with the same look as the phone app (cards, ring, tab bar; a sidebar
  on wide screens and a bottom bar on phones; light, dark or the browser's setting):
  - Checklist: progress ring, "up next", quick add in Vietnamese or English, Today / Upcoming / No
    date, lists, overdue and "move to tomorrow", task sheet (day, start and end time, reminder,
    repeat, list, priority, steps, link to the note).
  - Calendar: week and month, a dot on days with tasks, the day's tasks, add a task on that day.
  - Notes: folders as rows with a breadcrumb (new, rename, delete), pinned cards, tags, sub-pages
    (add, trail, nest under, make top level), the editor with the formatting bar, "/" menu and
    Markdown paste, pin, move, tags, download as Markdown, delete.
  - Search over notes (title, text, tags) and tasks.
  - Settings: language, appearance, default reminder, account (sign out, sign out everywhere),
    trash (restore, delete forever) and connected apps (see and end an agent's access).
- Same API as the app, same store and sync code; a person's tasks, pins and sub-pages travel as
  items, notes as notes.
- Checked in headless Edge (desktop and phone width): the landing page, quick add, tick, folders,
  sub-pages, the note menu and the calendar; offline data survives a reload.
- `WEB_PREVIEW=1` builds without the sign-in gate, only to look at the screens (never a release).

## Added after the first slice
- Sharing a note (through a team), comments with @mentions, version history with restore, AI summary
  (with the consent step), templates (built in, your own, "save as template"), import a Markdown
  file, read aloud and dictation (the browser's own speech support), notes keep their rich content
  (tables, callouts, toggles).
- Reminders as browser notifications while the page is open (Settings asks for permission).
- Installable and opens without a network: a manifest and a service worker keep the app's files.
- Keyboard shortcuts (N new note, T new task, / search, G then C, K, N or S to go somewhere).
- UX: in-page confirmations instead of the browser's dialogs, toasts for results and errors, a
  translated sync status and an offline bar, page titles per screen, visible keyboard focus, focus
  returns to what opened a sheet, a splash while the saved session is checked, ideas to start from
  on an empty day (also in the app).

- Images and files in notes: pick (an image is shrunk to 2048 px, JPEG 0.8), keep in IndexedDB,
  upload and download with the app's AttachmentSync, shown in the editor, a file opens as a
  download. Checked against the server: an image went up and showed in the note.
- Selecting several tasks (a button, or right-click a task): done, move to tomorrow, delete (with
  Undo), and the arrows for one task; dragging a task without a time to a new place.

- Teams and invitations (create, join with a code, members and roles, invite, revoke, rename,
  leave, delete). Checked against the server: create, invite, delete.
- Live cursors and who is in the note (the same CursorBoard as the app).
- Google sign-in: the server's own flow with PKCE, back to the site's address; the site's address
  must be in OAUTH_ALLOWED_REDIRECTS (docs/runbook.md). Checked: with Google off on the server the
  page says so; the round trip with Google itself needs a Google client and was not run.
- Unit tests for the browser database and the reminder timing.

- Text in images for search, read in the browser with tesseract.js (English and Vietnamese). It is
  off until it is turned on in Settings, because it loads the library from a CDN and about 20 MB of
  language data the first time; the images never leave the browser. Checked: a picture of
  "INVOICE 48213" added to a note was found by searching "invoice".

- Web Push reminders for closed pages: the server (package `internal/push`, migration 0024,
  routes `/v1/push*`, VAPID keys from `api admin vapid`) checks every 30 s, reads each task in the
  browser's time zone and pushes the reminder once; the service worker shows it. Checked end to end
  with a real browser: the browser subscribed (a Windows push address), a task due now was claimed
  and the push service accepted it (no failure logged). Unit tests, a PostgreSQL test and route
  tests cover the rest.

## Not done
- The notification itself was not seen on screen (the browser ran without a window); the push was
  accepted by the push service.
- Google sign-in with a real Google client, live cursors with a second person.

## End-to-end tests

- `pnpm e2e:web`: Playwright in a real browser. The `local` project (25 tests) needs no server; the `live` project (10 tests) starts a throwaway PostgreSQL database (docker compose) and the real Go server and drives two browsers. `--project=local|live` picks one; `E2E_CHANNEL=msedge` uses an installed Edge instead of Playwright's Chromium. CI runs it in the `web-e2e` job.
- `pnpm e2e:android`: adb and uiautomator against a running emulator or phone with the development build open on the Checklist tab and Metro running (`ADB=/path/to/adb`, `ANDROID_SERIAL` when several devices). Seven scenarios (tasks, swipe, views, calendar, notes with sub-page/pin/colour, search, settings); what a run makes is named `E2E …` and swept away at the end. `pnpm e2e:android notes` runs the scenarios whose name contains "notes".

## Android in CI, accessibility, big data, crash log

- `.github/workflows/android-e2e.yml` builds the development client, starts an emulator and runs `apps/mobile/e2e/ci-run.sh` every night and on demand (not on every push). The scenario that needs a signed-in account (the offline banner) is left out there with `E2E_SKIP=offline`. It has not run on GitHub yet: first run it by hand (Actions > Android e2e > Run workflow) and read the screenshots it uploads on failure.
- Web accessibility: `apps/web/e2e/local/a11y.spec.ts` runs axe (WCAG 2.1 A and AA) on every screen, the note, its menu and the command palette, in light and dark. Android: the `accessibility` scenario fails when a control on the four tabs has nothing to announce and lists controls under 36dp.
- Big data: `apps/mobile/src/store/perf.test.ts` seeds 3000 notes and 3000 tasks and keeps every read inside a budget (on a laptop each is well under 50 ms).
- Crash log: uncaught errors are kept in a setting (20 at most, emails and tokens taken out) and shown in Settings > Diagnostics, where the person can copy or share a report. Nothing is sent anywhere. A remote crash service would be a separate decision (it needs a server or a vendor).

## Checked with TalkBack on the emulator

TalkBack was turned on (`enabled_accessibility_services`) with the app open. What it showed: the screen title takes the focus first and is drawn as one unit, the icon buttons (new folder, folders, back) are single focus units, and a note card is one unit. Speech itself cannot be read headlessly (TalkBack does not log it), and TalkBack's own swipe gestures cannot be sent with `adb input`, so reading order by swipe was not walked; the accessibility scenario checks that every control has a name.

Found on the way, not fixed: with a hardware keyboard the **Tab** key cycles Folders and the first note card and never reaches the + button or the tab bar (the arrow keys do reach them). It is Android's sequential focus search with the floating bars drawn after the list; a fix would give those bars `nextFocus` links or a keyboard cluster.

Leave TalkBack off again when you are done (`settings delete secure enabled_accessibility_services`, `settings put secure accessibility_enabled 0`): while it is on, `uiautomator` and the e2e driver do not behave.

## Note links and error reports

- **A note's link (read only).** More > Share > Link (web and app). `POST /v1/notes/{id}/link` makes it (the same one while it is on), `DELETE` turns it off (a new one is a new address), `GET /v1/public/notes/{token}` reads the title and the text as Markdown with no sign-in (not cached, not indexed, 60 a minute per address, one 404 for unknown / off / deleted). The web version draws it at `#/s/<token>` from a parsed tree (never as HTML). Set `WEB_URL` on the server (the address the web version is served from) so the app can give out a whole address; the web version builds it from its own address. Editing through a link is not built: it needs anonymous writes, which is a decision about trust, not code.
- **Error reports.** Settings > Diagnostics > "Send report to the developer" (never automatic): `POST /v1/diagnostics`, the last 10 of each person are kept, ten an hour. Read them with `api admin diagnostics [--limit n]`.

## Sub-pages and the trash

- Deleting a note takes its sub-pages (to any depth) to the trash with it, as notes of their own at the same moment (the server hears each delete); the trash shows one item, the parent; restoring it brings back the sub-pages that went at the same moment (within a minute, for two devices' clocks and a long offline replay), and deleting it for good removes them too. A sub-page trashed earlier on its own stays in the trash.
- A press that is held (a note row's long press that starts choosing) must not lose its `onLongPress` while the finger is down: React Native then counts the release as a press, which unticks the row. The handler stays in place for as long as the row can be chosen.

