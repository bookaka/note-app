// Builds the calmnote brand files from one geometry, so every size and variant agrees.
// Run from anywhere: node build.mjs <output folder>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import opentype from "opentype.js";

const here = dirname(fileURLToPath(import.meta.url));
const out = process.argv[2];
mkdirSync(out, { recursive: true });
mkdirSync(join(out, "alternatives"), { recursive: true });

const C = {
  top: "#8995f5",
  bottom: "#4651d2",
  accent: "#5b67e0",
  accentDark: "#97a1f5",
  ink: "#17181d",
  soft: "#cdd1fa",
  flap: "#d9dcfb",
  white: "#ffffff",
};

const write = (name, text) => writeFileSync(join(out, name), text);
const gradient = (id) =>
  `<linearGradient id="${id}" x1="0.12" y1="0" x2="0.88" y2="1"><stop offset="0" stop-color="${C.top}"/><stop offset="1" stop-color="${C.bottom}"/></linearGradient>`;

// ---- the mark: a note sheet with a folded corner, a title and a calm check (1024 x 1024) -------
// The sheet: 500 x 620, corner radius 72, the top right corner cut by a fold of 170.
const SHEET =
  "M334 202H592L762 372V750A72 72 0 0 1 690 822H334A72 72 0 0 1 262 750V274A72 72 0 0 1 334 202Z";
const FLAP = "M592 202V344A28 28 0 0 0 620 372H762Z";
const CHECK = "M372 590L468 686L656 478";

/** The pieces of the mark, in a group, with the colours given. */
function markShapes({
  sheet = C.white,
  flap = C.flap,
  bars = C.soft,
  check = C.accent,
  detail = true,
}) {
  return [
    `<path d="${SHEET}" fill="${sheet}"/>`,
    detail ? `<path d="${FLAP}" fill="${flap}"/>` : "",
    detail ? `<rect x="334" y="290" width="190" height="34" rx="17" fill="${bars}"/>` : "",
    detail ? `<rect x="334" y="350" width="120" height="34" rx="17" fill="${bars}"/>` : "",
    `<path d="${CHECK}" fill="none" stroke="${check}" stroke-width="64" stroke-linecap="round" stroke-linejoin="round"/>`,
  ].join("");
}

const svg = (viewBox, body, extra = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"${extra}>${body}</svg>\n`;

/** Scales the 1024 mark about the middle of the canvas. */
const scaled = (s, inner) =>
  `<g transform="translate(512 512) scale(${s}) translate(-512 -512)">${inner}</g>`;

// 1. the app icon: a full square (the stores and phones round it themselves)
write(
  "icon.svg",
  svg(
    "0 0 1024 1024",
    `<defs>${gradient("g")}</defs><rect width="1024" height="1024" fill="url(#g)"/>${markShapes({})}`,
  ),
);
// 2. the same with rounded corners, for the web and for showing
write(
  "icon-rounded.svg",
  svg(
    "0 0 1024 1024",
    `<defs>${gradient("g")}</defs><rect width="1024" height="1024" rx="230" fill="url(#g)"/>${markShapes({})}`,
  ),
);
// 3. the favicon: no fold detail, the sheet and a heavier check, so it holds at 16 px
write(
  "favicon.svg",
  svg(
    "0 0 1024 1024",
    `<defs>${gradient("g")}</defs><rect width="1024" height="1024" rx="230" fill="url(#g)"/>${scaled(
      1.08,
      `<path d="${SHEET}" fill="${C.white}"/><path d="${FLAP}" fill="${C.flap}"/><path d="M372 560L474 662L668 440" fill="none" stroke="${C.accent}" stroke-width="84" stroke-linecap="round" stroke-linejoin="round"/>`,
    )}`,
  ),
);
// 4. Android adaptive icon: the background layer, and the foreground inside the safe zone
write(
  "adaptive-background.svg",
  svg(
    "0 0 1024 1024",
    `<defs>${gradient("g")}</defs><rect width="1024" height="1024" fill="url(#g)"/>`,
  ),
);
write("adaptive-foreground.svg", svg("0 0 1024 1024", scaled(0.72, markShapes({}))));
// 5. one colour (themed icons, the notification icon, stamps): the sheet with the check cut out
const hole = (s) =>
  `<defs><mask id="m"><rect width="1024" height="1024" fill="#fff"/><path d="${CHECK}" fill="none" stroke="#000" stroke-width="64" stroke-linecap="round" stroke-linejoin="round"/><rect x="334" y="290" width="190" height="34" rx="17" fill="#000"/><rect x="334" y="350" width="120" height="34" rx="17" fill="#000"/></mask></defs>${scaled(s, `<path d="${SHEET}" fill="#000" mask="url(#m)"/>`)}`;
write("mark-mono.svg", svg("0 0 1024 1024", hole(1)));
write("adaptive-monochrome.svg", svg("0 0 1024 1024", hole(0.72)));
write("notification.svg", svg("0 0 1024 1024", hole(1.18)));
// 6. the mark alone on a colour (no tile): a sheet on the page's own background
write(
  "mark.svg",
  svg(
    "0 0 1024 1024",
    `<defs>${gradient("g")}</defs>${markShapes({ sheet: "url(#g)", flap: C.accentDark, bars: "#aab2f7", check: C.white })}`,
  ),
);
// 7. the PWA's maskable icon (the safe zone is the middle 80%) and a white-less splash
write(
  "maskable.svg",
  svg(
    "0 0 1024 1024",
    `<defs>${gradient("g")}</defs><rect width="1024" height="1024" fill="url(#g)"/>${scaled(0.8, markShapes({}))}`,
  ),
);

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
function horizontal(name, { calm, note, rounded = true }) {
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
  const tile = 300;
  const gap = 56;
  const textX = tile + gap;
  const total = textX + w.width + 10;
  const height = tile;
  // the x-height sits on the tile's middle: the baseline is placed so the word is centred
  const baseline = tile / 2 + size * 0.5 * 0.5 + 6;
  const body = `<defs>${gradient("g")}</defs><g transform="scale(${tile / 1024})"><rect width="1024" height="1024" rx="${rounded ? 230 : 0}" fill="url(#g)"/>${markShapes({})}</g><g transform="translate(${textX} ${baseline})">${w.svg}</g>`;
  write(name, svg(`0 0 ${Math.ceil(total)} ${height}`, body));
}
horizontal("logo-horizontal.svg", { calm: C.ink, note: C.accent });
horizontal("logo-horizontal-dark.svg", { calm: "#f2f3f7", note: C.accentDark });
horizontal("logo-horizontal-white.svg", { calm: "#ffffff", note: "#dfe2ff" });

// ---- two other directions, to choose from (not wired into the app) ------------------------------
// B. "enso": an open ring (the calm circle) with a check that leaves it
write(
  "alternatives/b-enso.svg",
  svg(
    "0 0 1024 1024",
    `<defs>${gradient("g")}</defs><rect width="1024" height="1024" rx="230" fill="url(#g)"/><path d="M712 308A300 300 0 1 0 800 520" fill="none" stroke="#fff" stroke-width="72" stroke-linecap="round"/><path d="M392 536L480 624L784 300" fill="none" stroke="#fff" stroke-width="72" stroke-linecap="round" stroke-linejoin="round"/>`,
  ),
);
// C. "pages": two sheets, the front one with a soft line and a dot (notes and their sub-pages)
write(
  "alternatives/c-pages.svg",
  svg(
    "0 0 1024 1024",
    `<defs>${gradient("g")}</defs><rect width="1024" height="1024" rx="230" fill="url(#g)"/><rect x="330" y="190" width="440" height="560" rx="72" fill="#fff" fill-opacity="0.45"/><rect x="254" y="270" width="440" height="560" rx="72" fill="#fff"/><rect x="334" y="400" width="280" height="34" rx="17" fill="${C.soft}"/><rect x="334" y="470" width="200" height="34" rx="17" fill="${C.soft}"/><circle cx="364" cy="660" r="34" fill="${C.accent}"/><rect x="430" y="643" width="184" height="34" rx="17" fill="${C.accent}"/>`,
  ),
);
console.log("brand files written to", out);
