# Publishing calmnote on Google Play

What the code already does for the store, and what only you can do. The Play Console wording changes
from time to time: check each item against the current Play Console help when you reach it.

## Done in the repository

| Requirement | Where |
| --- | --- |
| Package id `me.calmnote.app`, version `1.0.0`, `versionCode` 1 | `apps/mobile/app.json` (raise `versionCode` for every upload) |
| Target API 36 | the generated `android/` build (Expo SDK 58) |
| Release signed with your own key, never in the repo | `docs/deploy-calmnote.md` → "Signing the Android release" |
| No cleartext (http) traffic in the release; debug builds keep it for Metro | `app.json` + the debug manifest |
| Only the permissions that are used: internet, microphone (dictation), camera and photos (attach and scan), notifications, biometrics (locked notes), vibrate, and location (reminders by place; see below) | `app.json` (`SCHEDULE_EXACT_ALARM` and `SYSTEM_ALERT_WINDOW` are blocked) |
| Delete the account inside the app | Settings → Account → Delete account; `POST /v1/account/erase` |
| Web page to request deletion | `https://calmnote.me/delete-account.html` |
| Privacy policy URL | `https://calmnote.me/privacy.html` |

Reminders use inexact alarms (no exact-alarm permission, so no "exact alarm" declaration form). Android may deliver a reminder some minutes late while the phone is in deep sleep (not measured: try it on a real phone).

## Reminders by place: background location (needs the extra Play review)

"Remind me when I arrive home" watches the places the person saved with Android geofencing, which
works with the app closed, so the app declares `ACCESS_BACKGROUND_LOCATION` (and, with it,
`ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION` and `RECEIVE_BOOT_COMPLETED`; there is no
foreground service, so no `FOREGROUND_SERVICE_LOCATION`). Google reviews this by hand. Before
submitting:

1. **Permissions declaration form** (Policy → App content → Sensitive app permissions → Location
   permissions): say the core feature is "task reminders when arriving at or leaving a place the
   user saved", why foreground-only cannot do it (the reminder must arrive when the app is closed),
   and that location never leaves the phone.
2. **Video** (the form asks for one): show the in-app explanation ("Location for reminders"), the
   permission requests including the phone Settings step for "Allow all the time", the Places
   screen, a task with "Remind me at a place", and the notification on arriving.
3. **Prominent disclosure:** the in-app dialog (`locationDisclosureBody` in the i18n files) says
   location is used even when the app is closed or not in use, and what for. It is shown before any
   location request, and only when the person first picks a place for a task, never at start. Keep
   the wording and the form consistent.
4. **After `expo prebuild`, read the merged manifest:** `ACCESS_BACKGROUND_LOCATION` must be there
   and `FOREGROUND_SERVICE_LOCATION` must not.
5. If you decide not to ship this at first, remove the `expo-location` plugin entry from
   `app.json` and the import of `src/places/geofence` from `index.js`; everything else works without.

In the Data safety form location is **not collected**: it is read on the device to decide, never
transmitted, and the saved places never leave the phone. Re-read the current definition of
"collect" when you fill the form.

## Only you can do

1. **Developer account** ($25, once). A personal account made after Nov 2023 must run a closed test
   with at least 12 testers for 14 days in a row before it may go to production (check the current rule).
2. **Create the mailbox `support@calmnote.me`** (or change the address in `privacy.html` and
   `delete-account.html`). The policy promises replies there.
3. **Build the bundle** with your key and upload it, with Play App Signing on:
   `cd apps/mobile && npx expo prebuild --platform android` then `cd android && ./gradlew bundleRelease`
   (the file is `app/build/outputs/bundle/release/app-release.aab`).
4. **Deploy the web** so the two pages are online before you submit the listing.
5. **Store listing:** name, short (80) and full (4000) description, icon 512×512, feature graphic
   1024×500, at least 2 phone screenshots. Draft text is at the end of this page.
6. **App content forms** (Policy → App content): privacy policy URL, ads (none), app access
   (give a test account: an email and password that works on your server), content rating
   questionnaire, target audience (13+), data safety (answers below), news/government/health
   declarations (none), account deletion URL.
7. **Test accounts for the reviewer:** create one on production and put it in "App access".

## Data safety form: the answers

Data is **encrypted in transit** (HTTPS). Users **can request deletion** (in the app and on the
web page). Nothing is sold. No data is used for ads or analytics.

| Data type | Collected | Shared | Why | Optional |
| --- | --- | --- | --- | --- |
| Email address | yes | no | account, sign-in | no |
| Other user-generated content: notes, tasks, comments | yes | no | the app's function (sync) | no |
| Photos and videos (attached to notes) | yes | no | the app's function | yes |
| Files and docs (attached to notes) | yes | no | the app's function | yes |
| Audio | no (speech is turned into text by the phone's own service; calmnote keeps no audio) | no | | |
| App info and performance: crash/diagnostic text | yes, only when the person presses Send | no | support | yes |
| Device or other IDs: push address (web) | yes, only if notifications are on in the browser | no | notifications | yes |
| Device or other IDs: push address (phone app, only once phone push is set up) | yes | yes, with Expo and Google (delivery) | notifications | yes |

"Shared" means sent to a third party for their own use. The service providers that store or process
data on your behalf (your server host, Cloudflare R2) are not "sharing". The notes chat sends the
few passages that answer a question to Google's Gemini API, only after the person agrees: Google
describes this as a service provider processing on your behalf; if you prefer to be cautious,
declare "Other user-generated content" as **shared** with Google for "App functionality" and note
that it is optional. Decide this with the current Play wording in front of you.

## Draft listing text

**Short (EN):** Your day and your notes in one calm place: tasks, notes, reminders, search by meaning.

**Short (VI):** Việc hằng ngày và ghi chú trong một nơi yên tĩnh: việc cần làm, ghi chú, nhắc nhở, tìm theo ý nghĩa.

**Full (EN):**
calmnote keeps your day and your notes together without noise.
- Today: what is left, what is late, and a ring that shows how far the day is. No streaks, no scores.
- Quick add: type or say "call Sam tomorrow 9am #work" and it becomes a task with its day, time and tag.
- Notes with checklists, folders, tags, pictures and files, locked notes, and a history you can go back to.
- Search by meaning: ask "what did I write about rent last month" and find the note, on your own server.
- Optional notes chat: ask a question and get an answer that quotes your notes, with the source to open. It says so when your notes do not hold the answer. Off until you agree.
- Share a note with people or teams, comment, and see edits arrive live.
- Widgets for today's tasks and quick add. Works offline and syncs when you are back.

**Full (VI):** (translate the points above, keeping the same claims.)
