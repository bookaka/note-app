// PNG files from the brand SVGs (a real browser draws them): node raster.mjs <brand folder>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire("file:///D:/project/note-app/package.json");
const { chromium } = require("@playwright/test");
const dir = process.argv[2];
mkdirSync(`${dir}/png`, { recursive: true });

/** [svg, size, output, options] */
const jobs = [
  ["icon.svg", 1024, "icon-1024.png"],
  ["icon.svg", 512, "play-store-512.png"],
  ["icon.svg", 180, "apple-touch-icon-180.png"],
  ["icon-rounded.svg", 192, "icon-192.png", { transparent: true }],
  ["icon-rounded.svg", 512, "icon-512.png", { transparent: true }],
  ["maskable.svg", 512, "maskable-512.png"],
  ["favicon.svg", 32, "favicon-32.png", { transparent: true }],
  ["favicon.svg", 48, "favicon-48.png", { transparent: true }],
  ["icon-rounded.svg", 1024, "splash-icon-1024.png", { transparent: true }],
  ["adaptive-foreground.svg", 1024, "adaptive-foreground-1024.png", { transparent: true }],
  ["adaptive-background.svg", 1024, "adaptive-background-1024.png"],
  ["adaptive-monochrome.svg", 1024, "adaptive-monochrome-1024.png", { transparent: true }],
  ["notification.svg", 96, "notification-96.png", { transparent: true, white: true }],
];
const browser = await chromium.launch({ channel: "msedge" });
const page = await browser.newPage({ viewport: { width: 1300, height: 700 } });
for (const [svg, size, out, o = {}] of jobs) {
  let text = readFileSync(`${dir}/${svg}`, "utf8");
  if (o.white) text = text.replace(/#000/g, "#fff");
  const url = "data:image/svg+xml;base64," + Buffer.from(text).toString("base64");
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    `<body style="margin:0;background:transparent"><img src="${url}" width="${size}" height="${size}" style="display:block">`,
  );
  await page.waitForFunction(() => document.images[0].complete);
  writeFileSync(
    `${dir}/png/${out}`,
    await page.screenshot({
      omitBackground: !!o.transparent,
      clip: { x: 0, y: 0, width: size, height: size },
    }),
  );
}
// the picture that shows when the address is shared (1200 x 630)
const logo =
  "data:image/svg+xml;base64," +
  Buffer.from(readFileSync(`${dir}/logo-horizontal-white.svg`, "utf8")).toString("base64");
await page.setViewportSize({ width: 1200, height: 630 });
await page.setContent(
  `<body style="margin:0;width:1200px;height:630px;display:flex;flex-direction:column;justify-content:center;gap:34px;padding:0 100px;box-sizing:border-box;background:radial-gradient(900px 500px at 85% 0%,#7b86ee,transparent 70%),linear-gradient(135deg,#5b67e0,#3a44b8);font-family:'Segoe UI',system-ui,sans-serif;color:#fff"><img src="${logo}" height="150" style="display:block;align-self:flex-start"><div style="font-size:46px;font-weight:600;line-height:1.2;max-width:1000px;white-space:nowrap">Your day and your notes, in one calm place.</div><div style="font-size:28px;opacity:.8">calmnote.me</div>`,
);
await page.waitForTimeout(300);
writeFileSync(
  `${dir}/png/og-1200x630.png`,
  await page.screenshot({ clip: { x: 0, y: 0, width: 1200, height: 630 } }),
);
await browser.close();
console.log("png files written");
