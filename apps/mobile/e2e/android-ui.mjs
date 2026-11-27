/**
 * A small driver for an Android emulator or phone with adb and uiautomator: it reads the screen as
 * a list of nodes (text, accessibility label, bounds, state) and taps, types and swipes by what is on
 * it. No extra tools are needed. The parsing is pure (android-ui.test.ts tests it).
 */
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

/**
 * @typedef {{ text: string, desc: string, cls: string, checked: boolean, checkable: boolean,
 *   clickable: boolean, focused: boolean, x1: number, y1: number, x2: number, y2: number }} UiNode
 */

const attr = (/** @type {string} */ node, /** @type {string} */ name) =>
  new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(node)?.[1] ?? "";

const unescapeXml = (/** @type {string} */ s) =>
  s
    .replace(/&#10;/g, "\n")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/** The nodes of a uiautomator dump that have a size. @param {string} xml @returns {UiNode[]} */
export function parseNodes(xml) {
  /** @type {UiNode[]} */
  const out = [];
  for (const m of xml.matchAll(/<node [^>]*>/g)) {
    const n = m[0];
    const b = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(n);
    if (!b) continue;
    const [x1, y1, x2, y2] = [Number(b[1]), Number(b[2]), Number(b[3]), Number(b[4])];
    if (x2 <= x1 || y2 <= y1) continue;
    out.push({
      text: unescapeXml(attr(n, "text")),
      desc: unescapeXml(attr(n, "content-desc")),
      cls: attr(n, "class"),
      checked: attr(n, "checked") === "true",
      checkable: attr(n, "checkable") === "true",
      clickable: attr(n, "clickable") === "true",
    focused: attr(n, "focused") === "true",
      x1,
      y1,
      x2,
      y2,
    });
  }
  return out;
}

/**
 * A query is a string (the text or the accessibility label, exactly) or an object:
 * { text } / { desc } exactly, { contains } in the text or the label, { starts } at their start,
 * and { checked } to also require a state.
 * @typedef {string | { text?: string, desc?: string, contains?: string, starts?: string, checked?: boolean }} Query
 */

/** @param {UiNode} n @param {Query} q */
export function matches(n, q) {
  if (typeof q === "string") return n.text === q || n.desc === q;
  if (q.text !== undefined && n.text !== q.text) return false;
  if (q.desc !== undefined && n.desc !== q.desc) return false;
  if (q.contains !== undefined && !n.text.includes(q.contains) && !n.desc.includes(q.contains))
    return false;
  if (q.starts !== undefined && !n.text.startsWith(q.starts) && !n.desc.startsWith(q.starts))
    return false;
  if (q.checked !== undefined && n.checked !== q.checked) return false;
  return true;
}

/** The first node that matches, preferring the smallest (the control, not what holds it). @param {UiNode[]} nodes @param {Query} q */
export function findNode(nodes, q) {
  const hits = nodes.filter((n) => matches(n, q));
  hits.sort((a, b) => (a.x2 - a.x1) * (a.y2 - a.y1) - (b.x2 - b.x1) * (b.y2 - b.y1));
  return hits[0];
}

/** The widest node that matches (the row, not the checkbox inside it). @param {UiNode[]} nodes @param {Query} q */
export function findWidest(nodes, q) {
  const hits = nodes.filter((n) => matches(n, q));
  hits.sort((a, b) => b.x2 - b.x1 - (a.x2 - a.x1) || b.y2 - b.y1 - (a.y2 - a.y1));
  return hits[0];
}

/**
 * What a screen reader would trip on: a control with nothing to announce (no text or label of its
 * own, and nothing with text inside its bounds), and a control smaller than 36dp either way
 * (reported separately: a view may take touches beyond its bounds, so a small one is a hint).
 * @param {UiNode[]} nodes @param {number} [density] dots per inch, 160 = 1dp per pixel
 */
export function auditNodes(nodes, density = 160) {
  const dp = density / 160;
  /** @type {string[]} */
  const unnamed = [];
  /** @type {string[]} */
  const small = [];
  for (const n of nodes) {
    if (!n.clickable) continue;
    const inside = nodes.some(
      (m) =>
        m !== n &&
        (m.text !== "" || m.desc !== "") &&
        m.x1 >= n.x1 &&
        m.y1 >= n.y1 &&
        m.x2 <= n.x2 &&
        m.y2 <= n.y2,
    );
    const where = `${n.cls.split(".").pop()} [${n.x1},${n.y1}][${n.x2},${n.y2}]`;
    if (n.text === "" && n.desc === "" && !inside) unnamed.push(where);
    if ((n.x2 - n.x1) / dp < 36 || (n.y2 - n.y1) / dp < 36)
      small.push(`${n.text || n.desc || where}`);
  }
  return { unnamed, small };
}

/**
 * What sticks out of the screen sideways: a text or a labelled control that starts left of the
 * screen or ends right of it (2 pixels of slack). A row cut off at the edge shows up here.
 * @param {UiNode[]} nodes @param {number} width
 */
export function sticksOut(nodes, width) {
  return nodes.filter((n) => (n.text !== "" || n.desc !== "") && (n.x2 > width + 2 || n.x1 < -2));
}

/** @param {UiNode} n */
export const center = (n) => ({
  x: Math.round((n.x1 + n.x2) / 2),
  y: Math.round((n.y1 + n.y2) / 2),
});

const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

export class Device {
  /** @param {{ adb?: string, serial?: string }} [o] */
  constructor(o = {}) {
    this.adb = o.adb ?? process.env.ADB ?? "adb";
    this.serial = o.serial ?? process.env.ANDROID_SERIAL;
  }

  /** @param {string[]} args @param {{ encoding?: BufferEncoding | "buffer" }} [o] */
  run(args, o = {}) {
    const full = [...(this.serial ? ["-s", this.serial] : []), ...args];
    return execFileSync(this.adb, full, {
      env: { ...process.env, MSYS_NO_PATHCONV: "1" },
      maxBuffer: 64 << 20,
      encoding: /** @type {any} */ (o.encoding ?? "utf8"),
    });
  }

  /** The screen now. The dump sometimes fails while the screen is changing, so it is tried again. */
  async dump() {
    for (let attempt = 0; ; attempt++) {
      try {
        const out = this.run(["shell", "uiautomator", "dump", "/sdcard/ui.xml"]);
        if (!/ERROR/.test(String(out)))
          return parseNodes(this.run(["exec-out", "cat", "/sdcard/ui.xml"]));
      } catch {
        // the same: try again
      }
      if (attempt >= 5) throw new Error("could not read the screen");
      await sleep(600);
    }
  }

  /**
   * Presses Tab on a hardware keyboard and returns the label (or text) of what has the focus after
   * each press, until every label in `want` has had it, the first one comes round again, or `max`
   * presses have been made.
   * @param {string[]} [want] @param {number} [max]
   */
  async tabOrder(want = [], max = 80) {
    /** @type {string[]} */
    const seen = [];
    /** @type {string[]} */
    const keys = []; // label and place, since a list repeats its labels (Restore, Restore, ...)
    for (let i = 0; i < max; i++) {
      await this.key(61); // KEYCODE_TAB
      const f = (await this.dump()).find((n) => n.focused);
      const label = f ? f.desc || f.text || `${f.cls} [${f.x1},${f.y1}][${f.x2},${f.y2}]` : "(nothing)";
      const key = f ? `${label}@${f.x1},${f.y1},${f.x2},${f.y2}` : label;
      if (keys.length > 0 && key === keys[0]) break;
      keys.push(key);
      seen.push(label);
      if (want.length > 0 && want.every((w) => seen.includes(w))) break;
    }
    return seen;
  }

  /** @param {Query} q */
  async find(q) {
    return findNode(await this.dump(), q);
  }

  /** @param {Query} q */
  async see(q) {
    return (await this.find(q)) !== undefined;
  }

  /** Waits until something matches (or, with gone, until nothing does). @param {Query} q @param {{ ms?: number, gone?: boolean }} [o] */
  async waitFor(q, o = {}) {
    const end = Date.now() + (o.ms ?? 12_000);
    for (;;) {
      const found = (await this.find(q)) !== undefined;
      if (found !== (o.gone ?? false)) return;
      if (Date.now() > end) {
        throw new Error(`${o.gone ? "still on screen" : "not on screen"}: ${JSON.stringify(q)}`);
      }
      await sleep(500);
    }
  }

  /** @param {number} x @param {number} y */
  async tapAt(x, y) {
    this.run(["shell", "input", "tap", String(x), String(y)]);
    await sleep(700);
  }

  /** Taps the control that matches as soon as it is on screen (one read of the screen, then the tap). @param {Query} q */
  async tap(q, ms = 12_000) {
    const end = Date.now() + ms;
    for (;;) {
      const n = findNode(await this.dump(), q);
      if (n) {
        const c = center(n);
        return this.tapAt(c.x, c.y);
      }
      if (Date.now() > end) throw new Error(`nothing to tap: ${JSON.stringify(q)}`);
      await sleep(300);
    }
  }

  /** Presses and holds the control that matches. @param {Query} q */
  async longPress(q) {
    await this.waitFor(q);
    const n = findWidest(await this.dump(), q); // the row, not the text inside it
    if (!n) throw new Error(`nothing to press: ${JSON.stringify(q)}`);
    const c = center(n);
    // a swipe that does not move is not read as a long press; a held touch is
    this.run([
      "shell",
      `input motionevent DOWN ${c.x} ${c.y}; sleep 1.2; input motionevent UP ${c.x} ${c.y}`,
    ]);
    await sleep(800);
  }

  /** @param {string} text */
  async type(text) {
    this.run(["shell", "input", "text", text.replace(/ /g, "%s").replace(/&/g, "\\&")]);
    await sleep(500);
  }

  /** @param {number} code */
  async key(code) {
    this.run(["shell", "input", "keyevent", String(code)]);
    await sleep(600);
  }

  back() {
    return this.key(4);
  }

  enter() {
    return this.key(66);
  }

  /** @param {number} x1 @param {number} y1 @param {number} x2 @param {number} y2 @param {number} [ms] */
  async swipe(x1, y1, x2, y2, ms = 350) {
    this.run([
      "shell",
      "input",
      "swipe",
      String(x1),
      String(y1),
      String(x2),
      String(y2),
      String(ms),
    ]);
    await sleep(800);
  }

  /** Swipes across the widest control that matches (a row), from the middle of it. @param {Query} q @param {"left" | "right"} dir */
  async swipeOn(q, dir) {
    await this.waitFor(q);
    const n = findWidest(await this.dump(), q);
    if (!n) throw new Error(`nothing to swipe: ${JSON.stringify(q)}`);
    const c = center(n);
    const w = n.x2 - n.x1;
    const dx = Math.round(w * 0.35);
    await this.swipe(
      c.x - (dir === "left" ? -dx : dx),
      c.y,
      c.x + (dir === "left" ? -dx : dx),
      c.y,
    );
  }

  /** @param {string} file */
  screenshot(file) {
    /** @type {unknown} */
    const png = this.run(["exec-out", "screencap", "-p"], { encoding: "buffer" });
    return import("node:fs").then((fs) => fs.writeFileSync(file, /** @type {Buffer} */ (png)));
  }

  /** Saves a picture of the screen. @param {string} file */
  screenshot(file) {
    const png = /** @type {Buffer} */ (this.run(["exec-out", "screencap", "-p"], { encoding: "buffer" }));
    writeFileSync(file, png);
  }

  /** The screen's width in pixels. */
  width() {
    const out = String(this.run(["shell", "wm", "size"]));
    const m = /(?:Override|Physical) size: (\d+)x(\d+)/.exec(out);
    return m ? Number(m[1]) : 1080;
  }

  /** The screen's density in dots per inch (160 = 1dp per pixel). */
  density() {
    const out = String(this.run(["shell", "wm", "density"]));
    const m = /(?:Override|Physical) density: (\d+)/.exec(out);
    return m ? Number(m[1]) : 160;
  }

  /** The visible texts and labels, for a failure message. */
  async describe() {
    const nodes = await this.dump();
    return [...new Set(nodes.flatMap((n) => [n.text, n.desc]).filter(Boolean))]
      .slice(0, 40)
      .join(" | ");
  }
}
