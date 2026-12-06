# UI enhancement: the plan against the real code (branch feat/ui-redesign)

Source: the design canvas "calmnote - Ink + Pink UI preview" and the plan from the design session.
The canvas was drawn from screenshots of 28 Nov, so names below are the real ones.

## What the code really has

| Plan item | Real code |
| --- | --- |
| Task storage | `apps/mobile/src/store/tasks.ts` (SQLite, synced as items); fields in `tasks/model.ts`: `day`, `startMin`, `endMin`, `remindMin`, `repeat`, `list`, `priority`, `doneDay`, `noteId`, `itemKey`, `parentId`, `order`. No `estimate_min`, `scheduled_start`, `duration_min`, `archived_at` or `focus_sessions` yet. A start time is minutes of a day, and `startMin` needs a `day`; a reminder needs a start. |
| Quick-add parser | `tasks/parse.ts` already returns spans `{start, end, kind: date, time, repeat, list, priority}` for Vietnamese and English; it lives in the mobile app, not `packages/shared`. |
| Theme | Mobile `src/ui/theme.tsx` (Palette); web `apps/web/src/styles.css` (CSS variables); the editor has its own defaults in `editor-web/index.html` and gets colours over the bridge. App font is the system font. |
| Tab bar | Mobile has a glass bottom bar (Checklist, Calendar, Notes, Search), no Focus tab; web has the sidebar. |
| Focus | Web only (`focus.tsx`, localStorage timer, lengths in settings). The phone had no Focus screen. |
| Widgets | `src/widgets/todo-widget.tsx` (react-native-android-widget, one list widget) plus `widget-data.ts`, `widget-actions.ts`. |
| Calendar | Web `calendar.tsx`: week or month, a day's list, drag a row onto a day. Phone `(main)/calendar.tsx`. |
| Slash menu, templates | `editor-web/slash-menu.ts`; built-in templates in `src/templates.ts` (meeting, weekly, trip) and the user's own. |
| Note and task link | Already two-way: a checklist item with a date becomes a task with `noteId` + `itemKey`; `tasks/link.ts` keeps them in step and the item in the note is the truth. |
| Dev gear button | Not located yet; check in a release build. |

## Corrections to the plan

- The note-task link exists (see above): the plan's "option A, task row is the truth" would reverse
  the current design, where the note item is the truth because notes sync by CRDT. Decide before
  touching it.
- Overdue "Let go": there is no archive. It was built as delete with Undo.
- The parser span kinds are `date`, `time`, `repeat`, `list`, `priority` (no `tag`).
- "Drag into the Calendar": built as a plain HTML drag on an hourly grid, not a 15-minute grid.
- Reorder uses the existing `order` column; the plan's `day_order` is not needed.
- Commits: PROJECT.md says "only when the user asks"; the user asked for commits in this work and
  for detailed English messages with no attribution lines.

## Done so far

Ink + Pink theme, signature button, empty and finished Checklist, calm "from earlier" card, parser
tint (web), coloured swipes (phone), Plan my day, Review, time blocks (web), Focus from a task
(F on web, a Focus screen on the phone, a long-press menu), empty-note hint, widget restyle plus
the ring and quick-add widgets, Plan my day that opens by itself (setting), a 9 pm review nudge, the
note's Checklist banner, the quick-add send button.

## Waiting for the user

Note-task source of truth, daily-log storage, archive for Let go, defaults (work window, review
time, start of day), and whether to review the Vietnamese copy.
