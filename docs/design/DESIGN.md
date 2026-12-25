# calmnote mobile: design rules

One page of rules so every screen looks like the same app. The code that carries them is
`apps/mobile/src/ui/` (`theme.tsx` for colour, `kit.tsx` for the parts). A screen takes its colours
from `usePalette()`, never from a literal, and its parts from `kit.tsx`.

## Two kinds of screen

| Kind | Header | Examples |
|---|---|---|
| **Tab screen** (a place you live in) | A large 32 pt title inside the page, actions to its right | Checklist, Calendar, Notes, Search |
| **Sub screen** (a place you visit) | The native bar only: back arrow and a 17 pt title. No second large title | Plan my day, Review, Places, Templates, Trash, Notices, Teams, Chat |

Both sit on `Screen`: the page colour with the soft pink wash at the top. A sub screen that is a
plain white page is a bug. Sheets (task, settings, folders, quick add) use `Sheet`.

## Colour

Light and dark palettes in `theme.tsx`. One accent: the ink (`accent`, near-black in light and white
in dark) carries the primary button and the selected thing. Pink (`pink`, `pinkText`, `accentSoft`)
marks "this is yours / selected / pinned" and soft icon backgrounds. Violet (`violetText`) is only for
links, dates and tags. Red (`danger`) is only for deleting. Text on a soft surface uses `textMuted`
at the smallest, never `textFaint` for anything you must read.

## Type scale

| Use | Size / weight |
|---|---|
| Tab title | 32 / 700, tracking -0.8 |
| Sub screen title (native bar) | 17 / 600 |
| Row title, button | 15-16 / 600 |
| Body | 15 / 400, line height 21 |
| Help text, meta | 13-14 / 400, `textMuted` |
| Section label | 12 / 600, uppercase not needed |

Nothing below 12. Dates and counts use the same wording rules as the rest of the text: a count of
one has its own string (`daysLeftOne`), because "1 days left" reads as broken.

## Shape and space

- Page padding 16 (20 on screens that scroll long text). Gap between blocks 12; inside a card 10-14.
- Card: `Card` (radius 18, hairline border, `surface`). A list of rows is one card with `Divider`
  between rows, not a card per row. A card per item only when each item has its own actions (Trash,
  Notices, Teams).
- Button: `Button`, a 48 high pill (radius 24). `compact` is 36 high for inside a card. One
  `primary` (ink) per screen; `secondary` is the soft fill; `danger` is a soft fill with red text.
  A disabled button keeps its shape and fades to 40 %; never a different grey block.
- Field: 48 high, radius 16, `fill` background, no border.
- Chip: 32 high pill, ink when selected.
- Icons: Feather, 18 in a row, 20 beside a title, 28 inside an `EmptyState` circle.

## Empty states

Always `EmptyState`: a soft pink circle with an icon, a short title saying what is missing, one
line of help, and one button only if there is something to do (Teams: Sign in). Never bare grey text.

## Motion and feedback

`FadeScreen` on entering a screen, `pressable` for press feedback, haptics on ticking a task. A toast
(`useToast`) for a result that needs no choice; an Alert only for a choice that cannot be undone.

## Checklist for a new screen

1. Tab screen or sub screen? Header as above, on `Screen`.
2. Colours from `usePalette()`; parts from `kit.tsx`.
3. Empty state, loading state, error state each designed (not a blank).
4. Touch targets at least 44 x 44.
5. Text readable at 12 and up, contrast at least 4.5 : 1 in both palettes.
6. A count is never "1 things".

## Typeface

Plus Jakarta Sans (SIL Open Font License), weights 400, 500, 600, 700 and 800, bundled in
`apps/mobile/assets/fonts`. It was chosen over Roboto, Inter, Manrope and Be Vietnam Pro by setting the
same Vietnamese lines in each: its stacked marks ("Việc", "Ước", "Nghiêng") stay clear at 13 to 16 pt, and
it suits the soft, rounded look. React Native picks a file per family name, so `ui/text.tsx` turns a
style's `fontWeight` into the matching family (`ui/fonts.ts`); use `Text` and `TextInput` from there, never
the ones from `react-native`. The note editor's web view carries a Latin and Vietnamese subset of the 400,
600 and 700 files inline (`editor-web/fonts`, built by `pnpm build:editor`); the web app serves the same files. Plus Jakarta Sans is a little
wider than Roboto, so one-line labels set `numberOfLines={1}` and `adjustsFontSizeToFit`.
