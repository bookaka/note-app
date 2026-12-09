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

## Still open (not changed)

- Search shows raw filters (`is:pinned`, `is:task`, `after:`, `before:`, `#`) as chips. Friendly labels
  ("Pinned", "Tasks", "Notes", "Open", "Done", "After a date", "Tags") that insert the filter would help
  people who never learned the syntax.
- The task sheet is dense: five chip rows (day, repeat, reminder, list, place) before the notes. Group
  into "When" and "More", with the place and list rows collapsed until used.
- Plan my day: the picked tasks look like done tasks (pink ring with a tick); a plain ring that fills
  would read as "choose". The footer buttons are glass, unlike the ink `Button`.
- Review: "Move to tomorrow" and "Let go" are two buttons per task; one primary and a secondary link
  would lower the weight. The "Add to Daily log" button still uses the old disabled grey.
- Chat, Settings, Folders and Connected apps were not restyled in this pass.
- Small labels such as "Anytime" and "Afternoon" on Checklist are 12 pt `textFaint`; use `textMuted`.
- The dev build's red error bar and "Tools" button were on every screenshot; they are not in release.
- New features: Scan to a note is a camera icon with no label next to + and folder on Notes (add the
  words on first use); Places has no map and no "use current location" feedback beyond a toast;
  Import has no screen on the phone yet.
