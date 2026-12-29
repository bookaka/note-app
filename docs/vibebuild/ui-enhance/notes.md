# UI enhancement: the plan against the real code (checked again 2026-12-25 on main, f141c0c)

Source: the design canvas "calmnote - Ink + Pink UI preview" and the plan from the design session.
The canvas was drawn from screenshots of 28 Nov, so names below are the real ones.

## What the code really has

| Plan item | Real code |
| --- | --- |
| Task storage | `apps/mobile/src/store/tasks.ts` (SQLite, synced as items); fields in `tasks/model.ts`: `day`, `startMin`, `endMin`, `remindMin`, `repeat`, `list`, `priority`, `doneDay`, `noteId`, `itemKey`, `parentId`, `order`. No `estimate_min`, `scheduled_start`, `duration_min`, `archived_at` or `focus_sessions` yet. A start time is minutes of a day, and `startMin` needs a `day`; a reminder needs a start. |
| Quick-add parser | `tasks/parse.ts` already returns spans `{start, end, kind: date, time, repeat, list, priority}` for Vietnamese and English; it lives in the mobile app, not `packages/shared`. |
| Theme | Mobile `src/ui/theme.tsx` (Palette); web `apps/web/src/styles.css` (CSS variables); the editor has its own defaults in `editor-web/index.html` and gets colours over the bridge. The phone and the editor use Plus Jakarta Sans (`src/ui/fonts.ts`, ed063a9); since 2026-12-25 the web app does too (`styles.css`, the same files as the editor). |
| Tab bar | Mobile has a glass bottom bar (`src/ui/tab-bar.tsx`: Checklist, Calendar, Notes, Search), no Focus tab; web has the sidebar, with one way to search (Ctrl K; the Search item shows only on a phone width). |
| Focus | Web: `focus.tsx` + `focus-timer.ts` (kept in localStorage). Phone: `app/focus.tsx`, opened from a task (added in this work). |
| Widgets | react-native-android-widget, three widgets: Todos (`src/widgets/todo-widget.tsx`), TodayRing (`ring-widget.tsx`), QuickAdd (`quick-widget.tsx`), plus `widget-data.ts`, `widget-actions.ts`. |
| Calendar | Web `calendar.tsx`: week or month, a day's list, drag a row onto a day. Phone `(main)/calendar.tsx`. |
| Slash menu, templates | `editor-web/slash-menu.ts`; built-in templates in `src/templates.ts` (meeting, weekly, trip) and the user's own. |
| Note and task link | Already two-way: a checklist item with a date becomes a task with `noteId` + `itemKey`; `tasks/link.ts` keeps them in step and the item in the note is the truth. |
| Dev gear button | Most likely the floating button of `expo-dev-menu` (its `fab/` code is only in the `debug` source set; `disableInRelease` has none). Not `src/dev-tools.ts`, which makes a test note. No app code to fix; not confirmed on a release build. |

## Corrections to the plan

- The note-task link exists (see above): the plan's "option A, task row is the truth" would reverse
  the current design, where the note item is the truth because notes sync by CRDT. Decide before
  touching it.
- Overdue "Let go": there is no archive. It was built as delete with Undo.
- The parser span kinds are `date`, `time`, `repeat`, `list`, `priority` (no `tag`).
- "Drag into the Calendar": built on a 15-minute grid on both the web (HTML drag, pull the bottom
  edge to resize) and the phone (hold, then drag; a grip under a block resizes). The rules (snap,
  resize, overlap columns, now line) are shared in `tasks/blocks.ts`. The web part runs in e2e; the
  phone part was tried by hand on an Android emulator (drag to a time, resize, Undo toast).
- Reorder uses the existing `order` column; the plan's `day_order` is not needed.
- Commits: PROJECT.md says "only when the user asks"; the user asked for commits in this work and
  for detailed English messages with no attribution lines.

## Done so far

Ink + Pink theme, signature button, empty and finished Checklist (the empty one shows the logo; the
finished card celebrates once a day; the finished group folds after five), calm "from earlier" card,
parser tint (web and phone), chips with an x in the phone's quick add, coloured swipes (phone), Plan my day,
Review, time blocks on a 15-minute grid (web and phone), "Set time" in the phone's long-press menu,
Focus from a task (F on web, a Focus screen on the phone, a long-press menu), D and T on a task and
hover buttons (web), empty-note hint with three starters, the "/" menu as a card, widget restyle
plus the ring and quick-add widgets, Plan my day that opens by itself (setting), a 9 pm review
nudge, the note's Checklist banner, the quick-add send button.

## Check of 2026-12-25: plan item by item

`handoff.md` and `plan.md` came from a cloud session that saw neither this code nor these notes, so
they call things open that are built or decided. feat/ui-redesign is merged into main. None of the
columns or tables in plan 0.5 exist, and none are needed by what is built. This was a reading of the
code; no tests or app were run for it.

| Plan | State | Not built, or built differently |
| --- | --- | --- |
| 0 Colours, InkButton | Built | `accent` is the ink. A selected thing is ink, not pink tint (054a36f). |
| 1 UI fixes | Built | Gear button: see above. |
| 2.1 Quick-add tint | Built | - |
| 2.2 Swipes | Built | Left shows Tomorrow and Delete as buttons to tap; a long drag on to the left moves to tomorrow (2026-12-25), and both directions tick when they arm. Delete is never done by a drag alone. |
| 2.3 Overdue card | Partly | No "Pick a date" on the card (web has a one-by-one triage) and no x to hide it for the day. Let go = delete with Undo. |
| 3a Focus from a task | Partly | Phone: the timer lives in screen state, so leaving the screen loses it, and nothing notifies at the end when the app is in the background. No saved sessions (decided). |
| 3b Plan my day | Built | Order is by up/down buttons, not drag. No load bar (decided). |
| 3c Note and task | Built, note item is the truth | The task opens its note but does not scroll to the item. |
| 4a Widgets | Built | The quick-add widget's second button is a new note, not the mic. Redraw after midnight waits for the periodic update (30 min). |
| 4b Review | Partly | No "Pick a date"; the 21:00 nudge can be turned off but not moved; no Sunday nudge, no "Plan next week". |
| 4c Time blocks | Built, web and phone | Uses `startMin`/`endMin`. |

The 4:00 day start only applies to Plan my day opening by itself (`tasks/plan.ts`). Everywhere else
"today" changes at midnight (`useClock` in `tasks/use-tasks.tsx`).

## Built on 2026-12-25 (what the table above calls missing)

The user asked for all of it, and took the recommendations: no Focus tab, Plus Jakarta Sans on the web,
"today" still changes at midnight, the Vietnamese copy is written first and read by the user later.

- Focus on the phone: the session is kept in the store (setting `focusSession`), so it goes on when
  the screen is left; a notification comes at its end; the Checklist shows it with the time left. Rules in
  `tasks/focus-timer.ts`.
- The card from earlier (phone and web): "Pick a date" for all of it, and an x that folds it to one
  line until tomorrow (`earlierHidden`). The tasks stay one tap away.
- Review: "Pick a date" (phone and web); the time of the nudge can be set (`reviewAt`, phone: the web has
  no nudge); on a Sunday the nudge is about the week; a tap on it opens Review.
- Plan next week (phone `app/plan-week.tsx`, web `#/plan-week`), opened from Review. Repeating tasks are
  left out. Rules in `tasks/plan.ts`.
- A task opens its note at its item (bridge message `showItem`; the document schema is unchanged).
- The quick-add widget has a microphone (`calmnote://quick-add?voice=1`); the whole widget is the "+".
- Plan my day: rows can be dragged; the arrows stay.

- Fixed on the web: the clock beside a checklist item did nothing. It now makes or opens the item's
  task, and the item shows its time, as on the phone (`tasks/badges.ts`, shared by both).

Not tried on a phone or an emulator: everything above on the phone. It passes the type check and Metro
bundles it; the widget and the notifications need a native build.

## Decided by the user (no work left on these)

- Note and task link: keep it as it is (the note item is the truth).
- Daily log: the "Daily log" note.
- "Let go": stays a delete with Undo; no archive, so no `archived_at` and no migration.
- Estimates, a load bar in Plan, saved Focus sessions and Focus hours in the week review: not now
  (they would need `estimate_min` and a `focus_sessions` table).
- Defaults stay: work window 9-18 (nothing uses it yet, as there is no load bar; the grid shows 6-22 and grows), review nudge 21:00, day starts 4:00.
- Not wanted: AI brain-dump, shared lists, habits with streaks.

## Still open

- Tried on an emulator (debug build `me.calmnote.app`): icon, theme, quick add, Plan my day, Set time
  and the time blocks. Later: the photo scan (`docs/backlog.md`). No record here of trying the widgets, Review, Focus, the 9 pm nudge, the
  celebration and the folding done group. Metro's file watcher misses edits on this Windows
  machine, so restart Metro after each change.
- The Vietnamese copy has not been read by the user (new on 2026-12-25: `reviewAt` to `focusLeave` in `vi.ts`).
- Outside the code: R2 credentials, `calmnote://auth/google` in `OAUTH_ALLOWED_REDIRECTS`, DNS, tag,
  push and deploy.
