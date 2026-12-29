# UI review of the mobile app (2026-12-09)

Method: 26 screenshots of the Android app on an emulator (Checklist, Calendar, Notes, Search,
Settings, Places, Plan, Focus, Review, Chat, Templates, Trash, Folders, Notices, Connected apps,
Teams, Quick add, New note, Sign in, task sheet, note editor), read against `DESIGN.md`.

## What works

- The tab screens (Checklist, Notes, Calendar) are calm and clear: one large title, a soft pink wash,
  white cards, a floating tab bar. The Getting started card and the "Add a task" bar are well placed.
- One accent and one pink used with restraint; light and dark palettes both defined.
- The new note's empty page (dashed pink box with starters) and the quick-add sheet are good first
  moments. The Review week chart is readable.

## Problems found, and what was done

| # | Finding | Severity | Done |
|---|---|---|---|
| 1 | Sub screens had two different looks: Plan and Review showed the title twice (native bar and a large title) with a double top gap; Trash, Notices, Templates, Teams, Chat were plain white with no wash | Moderate | Large duplicate title removed, top padding fixed; Trash, Notices, Templates, Teams, Places now sit on `Screen` |
| 2 | Empty states were bare grey text (Trash, Notices, Teams, Templates) | Moderate | `EmptyState` (icon, title, help, button) used in Trash, Notices, Teams |
| 3 | Buttons in four shapes: black pill, rectangle with 6 pt corners (Teams), grey disabled block (Places, Review), plain text links (Trash, Notices) | Moderate | One `Button` (48 pill, compact 36), used in Trash, Notices, Teams, Places |
| 4 | Template list and Trash rows were plain text lines with hairlines, no affordance | Moderate | Cards with icon and dividers; Trash and Notices items are cards with their own buttons |
| 5 | "1 tasks done", "1 days left", "1 notes" | Minor | Singular strings for Review, Trash |
| 6 | Fields: three radii (6, 14, 16) | Minor | Field rule is 48 high, radius 16 (Places, Teams); others to follow |

## Second pass (same day)

| # | Finding | Done |
|---|---|---|
| 7 | Search offered raw filters (`is:pinned`, `after:`) | Chips read "Pinned", "Tasks", "Notes", "Not done", "Done", "After a date", "Before a date", "A tag" and still insert the filter; the empty page uses `EmptyState` |
| 8 | Task sheet: five chip rows before the notes | List and place are folded under "More options" (open when the task already has one); the focus, add and delete buttons use `Button` |
| 9 | Plan: picked tasks looked like done tasks | A picked task is an ink filled circle with a tick; the footer uses `Button` |
| 10 | Review: two equal buttons per task; old grey save button | "Move to tomorrow" is the compact primary, "Let go" the compact secondary; save and the field follow the button and field rules |
| 11 | Chat: outlined boxes, text "Send" | Soft page, `EmptyState`, example questions as cards with an arrow, a pill field and a round send button |
| 12 | Notes with no notes: three differently drawn buttons | `EmptyState` with Write, Scan to a note and From a template, so scanning can be found |
| 13 | Section labels 12 pt | 13 pt |

## Still open (not changed)

- The task sheet's Repeat and Remind rows: done in 1a9c043 (one scrolling line each).
- Settings, Folders and Connected apps were checked in code only: they already use `Card`, `Divider`,
  `Segmented` and `SectionLabel`; the settings sheet was not captured on screen.
- Places: a tap on a place renames it, changes its circle, moves it to where you stand, or opens it
  in the phone's maps app (2026-12-25). No map inside the app, on purpose: its tiles would come from a
  map service that would then learn where the places are, and the places are promised to stay on the
  phone. Import has a phone screen since 1a9c043.
- The dev build's red error bar and "Tools" button are on every screenshot; they are not in release.
