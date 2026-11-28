# calmnote brand

The mark is a note sheet with a folded corner, a title and a calm check: a note and a checklist in
one shape, on the app's indigo.

| File                                                           | Use                                                                                    |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `icon.svg`, `png/icon-1024.png`                                | the app icon as the stores want it: a full square (the phone rounds it)                |
| `icon-rounded.svg`                                             | the same with rounded corners, for pages and slides                                    |
| `favicon.svg`                                                  | the tab icon: no detail lines and a heavier check, so it holds at 16 px                |
| `adaptive-foreground.svg`, `adaptive-background.svg`           | Android adaptive icon layers (the mark sits inside the safe zone)                      |
| `adaptive-monochrome.svg`, `notification.svg`, `mark-mono.svg` | one colour: Android themed icons, the status-bar notification icon, stamps and prints  |
| `mark.svg`                                                     | the sheet alone, on a page's own background                                            |
| `maskable.svg`                                                 | the web app's maskable icon (the safe zone is the middle 80%)                          |
| `logo-horizontal.svg`, `-dark.svg`, `-white.svg`               | the mark with the name: on light, on dark, on the brand colour                         |
| `png/`                                                         | every size the app, the web version and the stores need, plus the 1200x630 share image |
| `alternatives/`                                                | two other directions that were not chosen                                              |

Colours: gradient `#8995f5` to `#4651d2`, accent `#5b67e0` (`#97a1f5` on dark), ink `#17181d`.
The name is set in Varela Round (SIL Open Font License) and drawn as outlines, so the files need
no font.

## Making the files again

The scripts in `tools/` write the SVGs from one geometry and then the PNGs. They are not part of the
app's dependencies:

```bash
mkdir /tmp/brand && cd /tmp/brand && npm init -y && npm install opentype.js@1.3.4
curl -L -o VarelaRound-Regular.ttf https://github.com/google/fonts/raw/main/ofl/varelaround/VarelaRound-Regular.ttf
cp <repo>/assets/brand/tools/*.mjs .
node build.mjs <repo>/assets/brand      # the SVGs
node raster.mjs <repo>/assets/brand     # the PNGs (needs Playwright and an installed Edge or Chrome)
```

After that copy what the app uses: `favicon.svg` to `apps/web/public/icon.svg`, the PNGs named in
`apps/web/public` and `apps/mobile/assets` (see `docs/deploy-calmnote.md` for the app's icon settings in
`apps/mobile/app.json`).
