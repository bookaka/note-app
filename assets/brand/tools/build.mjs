// Builds the calmnote brand files from one geometry, so every size and variant agrees.
// Run from a folder that has opentype.js and VarelaRound-Regular.ttf: node build.mjs <output folder>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import opentype from "opentype.js";

const here = dirname(fileURLToPath(import.meta.url));
const out = process.argv[2];
mkdirSync(out, { recursive: true });

const C = {
  ink: "#111114",
  pink: "#ff5c93",
  pinkText: "#e8337a", // the same pink, deep enough to read as text on white
  white: "#ffffff",
};

const write = (name, text) => writeFileSync(join(out, name), text);
const svg = (body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">${body}</svg>\n`;
const scaled = (s, inner, dx = 0, dy = 0) =>
  `<g transform="translate(${512 + dx} ${512 + dy}) scale(${s}) translate(-512 -512)">${inner}</g>`;
const tile = `<rect width="1024" height="1024" fill="${C.ink}"/>`;

// ---- the mark: a note page with a folded corner and a "c", a hard pink shadow behind (1024 x 1024)
// The page: 500 x 620, corner radius 72, the top right corner cut by a fold of 170.
const PAGE =
  "M334 202H592L762 372V750A72 72 0 0 1 690 822H334A72 72 0 0 1 262 750V274A72 72 0 0 1 334 202Z";
const FOLD = "M592 202V344A28 28 0 0 0 620 372H762Z";
const LETTER = "M612 440A140 140 0 1 0 612 640";
const line = (color, w) =>
  `stroke="${color}" stroke-width="${w}" stroke-linejoin="round" stroke-linecap="round"`;

/** The mark in the colours given (ink: outline and letter; page: the paper). */
function mark({
  ink = C.ink,
  page = C.white,
  shadow = C.pink,
  fold = C.pink,
  letter = 84,
  outline = 40,
}) {
  return [
    `<path d="${PAGE}" fill="${shadow}" transform="translate(46 46)" ${line(shadow, outline)}/>`,
    `<path d="${PAGE}" fill="${page}" ${line(ink, outline)}/>`,
    `<path d="${FOLD}" fill="${fold}" ${line(ink, outline)}/>`,
    `<path d="${LETTER}" fill="none" ${line(ink, letter)}/>`,
  ].join("");
}
// the mark sits left and up of the middle because of its shadow: this puts it on the middle
const MID = { dx: -11, dy: -11 };

// 1. the app icon: a full square (the stores and phones round it themselves)
write("icon.svg", svg(`${tile}${scaled(1, mark({}), ...Object.values(MID))}`));
// 2. the same with rounded corners, for the web and for showing
write(
  "icon-rounded.svg",
  svg(
    `<rect width="1024" height="1024" rx="230" fill="${C.ink}"/>${scaled(1, mark({}), MID.dx, MID.dy)}`,
  ),
);
// 3. the favicon: a larger page and a heavier letter, so it holds at 16 px
write(
  "favicon.svg",
  svg(
    `<rect width="1024" height="1024" rx="230" fill="${C.ink}"/>${scaled(1.16, mark({ letter: 100, outline: 20 }), MID.dx * 1.16, MID.dy * 1.16)}`,
  ),
);
// 4. Android adaptive icon: the background layer, and the foreground inside the safe zone
write("adaptive-background.svg", svg(tile));
write("adaptive-foreground.svg", svg(scaled(0.72, mark({}), MID.dx * 0.72, MID.dy * 0.72)));
// 5. one colour (themed icons, the notification icon, stamps): the page with the letter cut out
const hole = (s) =>
  `<defs><mask id="m"><rect width="1024" height="1024" fill="#fff"/><path d="${LETTER}" fill="none" stroke="#000" stroke-width="84" stroke-linecap="round"/></mask></defs>${scaled(s, `<path d="${PAGE}" fill="#000" mask="url(#m)"/>`)}`;
write("mark-mono.svg", svg(hole(1)));
write("adaptive-monochrome.svg", svg(hole(0.72)));
write("notification.svg", svg(hole(1.18)));
// 6. the mark alone (no tile), for a light page
write("mark.svg", svg(mark({})));
// 7. the PWA's maskable icon (the safe zone is the middle 80%)
write("maskable.svg", svg(`${tile}${scaled(0.8, mark({}), MID.dx * 0.8, MID.dy * 0.8)}`));

// ---- the name, as outlines (Varela Round, SIL Open Font License) -------------------------------
const font = opentype.parse(readFileSync(join(here, "VarelaRound-Regular.ttf")).buffer.slice(0));
function word(parts, size, x, y, weight) {
  let cx = x;
  const paths = [];
  for (const [text, color] of parts) {
    const p = font.getPath(text, cx, y, size);
    paths.push(
      `<path d="${p.toPathData(2)}" fill="${color}" stroke="${color}" stroke-width="${weight}" stroke-linejoin="round"/>`,
    );
    cx += font.getAdvanceWidth(text, size);
  }
  return { svg: paths.join(""), width: cx - x };
}
function horizontal(name, { calm, note, tileColor = C.ink }) {
  const size = 230;
  const w = word(
    [
      ["calm", calm],
      ["note", note],
    ],
    size,
    0,
    0,
    7,
  );
  const side = 300;
  const textX = side + 56;
  const total = textX + w.width + 10;
  // the x-height sits on the tile's middle: the baseline is placed so the word is centred
  const baseline = side / 2 + size * 0.5 * 0.5 + 6;
  const body = `<g transform="scale(${side / 1024})"><rect width="1024" height="1024" rx="230" fill="${tileColor}"/>${scaled(1, mark({ ink: tileColor }), MID.dx, MID.dy)}</g><g transform="translate(${textX} ${baseline})">${w.svg}</g>`;
  write(
    name,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${Math.ceil(total)} ${side}">${body}</svg>\n`,
  );
}
horizontal("logo-horizontal.svg", { calm: C.ink, note: C.pinkText });
horizontal("logo-horizontal-dark.svg", { calm: C.white, note: C.pink, tileColor: "#24242b" }); // a tile that shows on the dark
console.log("brand files written to", out);
