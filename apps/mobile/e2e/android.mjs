#!/usr/bin/env node
/**
 * End-to-end tests of the app on a running Android emulator or phone (adb), driven through what is on
 * the screen (apps/mobile/e2e/android-ui.mjs). It needs:
 *   - the development build installed and open on the Checklist tab, with Metro running
 *     (`expo start --dev-client`) so the app is loaded;
 *   - adb on the PATH, or ADB=/path/to/adb (and ANDROID_SERIAL when several devices are connected).
 * Everything the tests make has a name with a run id and is deleted at the end, so a phone with real
 * data can be used; the app's own data is never cleared.
 *
 *   pnpm e2e:android            all scenarios
 *   pnpm e2e:android notes      the scenarios whose name contains "notes"
 */
import { auditNodes, Device, findWidest, sticksOut } from "./android-ui.mjs";

const d = new Device();
const run = Date.now().toString(36).slice(-5);
const only = process.argv.slice(2);
/** @type {{ name: string, ms: number, error?: string }[]} */
const results = [];
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

/** @param {string} name @param {() => Promise<void>} body */
async function scenario(name, body) {
  if (only.length > 0 && !only.some((o) => name.includes(o))) return;
  // E2E_SKIP="offline,search": scenarios left out (a phone that is not signed in has no sync banner)
  const skip = (process.env.E2E_SKIP ?? "").split(",").filter(Boolean);
  if (skip.some((o) => name.includes(o))) return;
  await recover().catch(() => undefined); // every scenario starts from the Checklist tab
  const t0 = Date.now();
  process.stdout.write(`  ${name} ... `);
  try {
    await body();
    results.push({ name, ms: Date.now() - t0 });
    console.log(`ok (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    let screen = "";
    try {
      screen = await d.describe();
      await d.screenshot(`e2e-android-${name.replace(/\W+/g, "-")}.png`);
    } catch {
      // the screen could not be read either
    }
    results.push({ name, ms: Date.now() - t0, error });
    console.log(`FAILED\n      ${error}\n      on screen: ${screen}`);
    await recover();
  }
}

/** Gets back to a known place: the Checklist tab with nothing open. */
async function recover() {
  if (await d.see("Fast Refresh")) await d.back(); // the developer menu opened
  if (await d.see({ text: "Repeat" })) await d.back(); // a task sheet was left open
  for (let i = 0; i < 4; i++) {
    if (await d.see("Add a task")) {
      if (await d.see({ desc: "New task" }))
        await d.back(); // the quick-add sheet is open
      else break;
    } else {
      await d.back();
    }
  }
  if (await d.see({ desc: "Checklist" })) await d.tap({ desc: "Checklist" });
}

/** The checkbox of a task. @param {string} title @param {boolean} [checked] */
const box = (title, checked) => ({ desc: title, ...(checked === undefined ? {} : { checked }) });

/** Adds a task on the Checklist with the quick-add sheet. @param {string} text */
async function addTask(text, bar = "Add a task") {
  await d.tap(bar);
  await d.waitFor({ desc: "New task" });
  await d.type(text);
  await d.tap({ desc: "Add" });
  await d.waitFor({ desc: "New task" }, { gone: true });
}

/**
 * Deletes a task by swiping its row to the left and pressing the bin; with undo, presses "Undo" on the
 * message that follows (it is on screen only a few seconds) and waits for the task to be back.
 * @param {string} title @param {boolean} [undo]
 */
async function deleteTask(title, undo = false) {
  if (!(await d.see({ desc: title }))) return;
  const dp = d.density() / 160;
  for (let attempt = 0; attempt < 3; attempt++) {
    await sleep(1000); // a row that has just changed is still settling
    await d.swipeOn({ desc: title }, "left");
    // the swipe buttons are hidden from the accessibility tree (a screen reader gets the row's actions
    // instead), so the screen reader view cannot find the bin: it is the right-most 64dp of the row
    const row = findWidest(await d.dump(), { desc: title });
    if (!row) throw new Error(`no row for ${title}`);
    // low in the row: the developer build's floating Tools button can sit over the middle of it
    await d.tapAt(Math.round(row.x2 - 32 * dp), Math.round(row.y1 + (row.y2 - row.y1) * 0.9));
    // what followed: the message with Undo (the bin was hit) or the task's own sheet (it was missed).
    // The message is on screen for five seconds, so it is pressed from the very screen that shows it.
    const end = Date.now() + 8000;
    let opened = false;
    while (Date.now() < end) {
      const nodes = await d.dump();
      const undoBtn = nodes.find((n) => n.desc === "Undo");
      if (undoBtn) {
        if (undo) {
          await d.tapAt(
            Math.round((undoBtn.x1 + undoBtn.x2) / 2),
            Math.round((undoBtn.y1 + undoBtn.y2) / 2),
          );
          await d.waitFor({ desc: title });
          return;
        }
        break;
      }
      if (nodes.some((n) => n.text === "Repeat")) {
        opened = true;
        break;
      }
    }
    if (!opened) break;
    await d.back();
    await sleep(500);
  }
  if (undo) throw new Error(`could not undo the deletion of ${title}`);
  await d.waitFor({ desc: title }, { gone: true });
}

/** Leaves the open note with the header arrow (a press can be taken by a closing sheet or the keyboard). */
async function leaveNote() {
  for (let i = 0; i < 4; i++) {
    await d.tap({ desc: "Navigate up" }).catch(() => undefined);
    if (
      await d.waitFor({ desc: "New note" }, { ms: 2500 }).then(
        () => true,
        () => false,
      )
    )
      return;
  }
  throw new Error("could not leave the note");
}

/** Scrolls the open note menu until an entry is on screen, then taps it. @param {string} label */
async function tapInMenu(label) {
  for (let i = 0; i < 4 && !(await d.see({ starts: label })); i++)
    await d.swipe(540, 2000, 540, 700);
  await d.tap({ starts: label });
}

/** "1 of 3 done today" -> 1 */
async function doneToday() {
  const n = await d.find({ contains: "done today" });
  const m = /^(\d+) of (\d+) done today/.exec(n?.desc ?? "");
  if (!m) throw new Error("the progress ring says nothing");
  return Number(m[1]);
}

/** Deletes a note from the Notes tab by a part of its title (the menu's Delete). @param {string} part */
async function deleteNote(part) {
  await d.tap({ contains: part });
  await d.tap({ desc: "More" });
  await tapInMenu("Delete");
  await d.tap({ desc: "Delete" }, 3000).catch(() => undefined); // the confirmation, when there is one
  await sleep(800);
  await d.tap({ desc: "Notes" });
}

/**
 * Gives the keyboard focus a clean start: after touches, Android keeps the focus where a finger
 * last put it and the first Tab can find nothing (found while running these scenarios one after
 * another; on their own, from a fresh start, they passed). Home and back to the app resets it.
 */
async function freshKeyboardFocus() {
  d.run(["shell", "input", "keyevent", "3"]); // KEYCODE_HOME
  await sleep(1200);
  d.run(["shell", "am", "start", "-n", "dev.note.spike/.MainActivity"]);
  await d.waitFor({ desc: "Checklist" }, { ms: 20_000 });
  await sleep(1500);
}

/** Deletes what an earlier run left behind (a run that stopped halfway). */
async function sweep() {
  await d.tap({ desc: "Notes" });
  for (let i = 0; i < 10 && (await d.see({ contains: "E2E " })); i++) await deleteNote("E2E ");
  await d.tap({ desc: "Checklist" });
  // a run may have left tasks under any of the three views
  for (const view of ["Today", "Upcoming", "No date"]) {
    await d.tap({ starts: view }).catch(() => undefined);
    await sleep(500);
    for (let i = 0; i < 12; i++) {
      // a task row is named by its label (its text lives in a child), so look at labels only
      const rows = (await d.dump()).filter(
        (n) => n.desc.startsWith("E2E ") && n.cls.endsWith("Button"),
      );
      const widest = rows.sort((x, y) => y.x2 - y.x1 - (x.x2 - x.x1))[0];
      if (!widest) break;
      await deleteTask(widest.desc);
    }
  }
  await d.tap({ starts: "Today" }).catch(() => undefined);
}

/**
 * Deletes forever what the runs left in the Trash. Only rows named "E2E …" go: the Trash may hold
 * things that are not ours. Leaves the app on the Checklist tab.
 */
async function sweepTrash() {
  await recover(); // the developer menu can be open over the screen
  await d.tap({ desc: "Account" });
  await d.waitFor({ contains: "Appearance" });
  await d.tap("Trash");
  await d.waitFor({ contains: "days left" }, { ms: 8000 }).catch(() => undefined);
  for (let i = 0; i < 60; i++) {
    const nodes = await d.dump();
    const label = nodes.find((n) => n.text.startsWith("E2E ") || n.text.startsWith("📁 E2E "));
    if (!label) break;
    // the row's own button: the "Delete forever" one level with its label
    const mid = (label.y1 + label.y2) / 2;
    const button = nodes
      .filter((n) => n.desc === "Delete forever" && n.y1 <= mid && n.y2 >= mid)
      .sort((a, b) => a.y1 - b.y1)[0];
    if (!button) break;
    await d.tapAt(Math.round((button.x1 + button.x2) / 2), Math.round((button.y1 + button.y2) / 2));
    await d
      .tap({ text: "DELETE FOREVER" }, 4000)
      .catch(() => d.tap({ text: "Delete forever" }, 2000));
    await sleep(500);
  }
  await d.key(111); // Esc: back to the screen before
  await d.waitFor({ desc: "Checklist" }, { ms: 8000 }).catch(() => undefined);
  await d.tap({ desc: "Checklist" });
}

console.log("Android end-to-end run", run);
await recover().catch(() => undefined); // closes the developer menu or a stray screen first
if (!(await d.see({ desc: "Checklist" })) && !(await d.see("Add a task"))) {
  console.error("Open the app on the Checklist tab first (with Metro running).");
  process.exit(2);
}
await recover();
await sweep();

await scenario("checklist: a task is added, ticked, deleted and brought back", async () => {
  const name = `E2E task ${run}`;
  await addTask(`${name} today`);
  await d.waitFor(box(name, false));
  const before = await doneToday();
  await d.tap(box(name, false));
  await sleep(800);
  if ((await doneToday()) !== before + 1) throw new Error("the ring did not count the task");
  await d.tap(box(name, true)); // untick
  await d.waitFor(box(name, false));

  await deleteTask(name, true); // deleted, then brought back with Undo
  await deleteTask(name);
});

await scenario("checklist: swiping right completes a task", async () => {
  const name = `E2E swipe ${run}`;
  await addTask(`${name} today`);
  await d.waitFor(box(name, false));
  const before = await doneToday();
  await d.swipeOn({ desc: name }, "right");
  await sleep(800);
  if ((await doneToday()) !== before + 1)
    throw new Error("swiping right did not complete the task");
  await deleteTask(name);
});

await scenario("checklist: the three views", async () => {
  await d.tap({ starts: "Upcoming" });
  await d.waitFor({ desc: "Upcoming", contains: undefined, checked: true }).catch(() => undefined);
  await d.tap({ starts: "No date" });
  await sleep(500);
  await d.tap({ starts: "Today" });
  await d.waitFor({ contains: "left today" }).catch(async () => d.waitFor("All done today"));
});

await scenario(
  "keyboard: Tab reaches the + button and the tab bar on every main screen",
  async () => {
    await freshKeyboardFocus();
    // React Native 0.88 made a ScrollView wrap Tab round inside itself (plugins/with-keyboard-focus.js)
    for (const [tab, mustReach] of /** @type {const} */ ([
      ["Checklist", ["Search", "Add a task"]],
      ["Calendar", ["Search", "Add a task"]],
      ["Notes", ["Search", "New note"]],
    ])) {
      await d.tap({ desc: tab });
      await sleep(800);
      const order = await d.tabOrder([...mustReach]);
      for (const want of mustReach) {
        if (!order.includes(want))
          throw new Error(`on ${tab}, Tab never reached "${want}": ${order.join(" > ")}`);
      }
    }
    await d.tap({ desc: "Checklist" });
  },
);

await scenario(
  "keyboard: Esc goes back from a screen, and Enter presses the focused control",
  async () => {
    await freshKeyboardFocus();
    await d.tap({ desc: "Account" });
    await d.tap({ contains: "Teams" });
    await d.waitFor("Team name");
    await d.key(111); // KEYCODE_ESCAPE
    await d.waitFor({ desc: "Checklist" });
    if (await d.see("Team name")) throw new Error("Esc did not leave the Teams screen");
    // Tab to the Notes tab and press Enter
    const order = await d.tabOrder(["Notes"], 80);
    if (!order.includes("Notes")) throw new Error("Tab never reached the Notes tab");
    await d.key(66); // KEYCODE_ENTER
    await d.waitFor("New folder");
    await d.tap({ desc: "Checklist" });

    // a screen with a header: Tab reaches its back button, and Enter on it goes back
    // (the header is a Material AppBarLayout, a keyboard cluster that Tab skips unless the plugin lifts that)
    await d.tap({ desc: "Account" });
    await d.tap({ contains: "Teams" });
    await d.waitFor("Team name");
    const onTeams = await d.tabOrder(["Navigate up"], 40);
    if (!onTeams.includes("Navigate up"))
      throw new Error(`Tab never reached the back button: ${onTeams.join(" > ")}`);
    await d.key(66);
    await d.waitFor({ desc: "Checklist" });
    if (await d.see("Team name")) throw new Error("Enter on the back button did not leave Teams");
  },
);

await scenario("layout: awkward titles stay inside the screen on the main screens", async () => {
  // very long words and addresses, many words: nothing may stick out of the screen sideways
  const word = "Pneumonoultramicroscopicsilicovolcanoconiosis".repeat(2);
  const address = `https://example.com/a/very/long/address/${"segment-".repeat(10)}end`;
  const names = [
    `E2E ${word} ${run}`,
    `E2E ${address} ${run}`,
    `E2E ${"many words in one task title ".repeat(6)}${run}`,
  ];
  for (const name of names) await addTask(name); // no day: they are under "No date"
  const width = d.width();
  const shots = process.env.LAYOUT_SHOTS;
  try {
    for (const tab of ["Checklist", "Calendar", "Notes"]) {
      await d.tap({ desc: tab });
      await sleep(1200);
      // the new tasks have no day, so they are under "No date"
      if (tab === "Checklist") {
        await d.tap({ starts: "No date" });
        await sleep(800);
        if (!(await d.see({ contains: "Pneumonoultra" })))
          throw new Error("the long task is not on the list: the check would prove nothing");
      }
      if (shots) d.screenshot(`${shots}/layout-${tab}.png`);
      const out = sticksOut(await d.dump(), width).map((n) => n.text || n.desc);
      if (out.length > 0)
        throw new Error(`on ${tab}, sticking out of the screen: ${out.join(" | ")}`);
    }
  } finally {
    await d.tap({ desc: "Checklist" });
    for (const name of names) await deleteTask(name).catch(() => undefined);
    await d.tap({ starts: "Today" }).catch(() => undefined);
  }
});

await scenario("calendar: a task is added on the chosen day from the + button", async () => {
  const name = `E2E cal ${run}`;
  await d.tap({ desc: "Calendar" });
  await d.waitFor("Week");
  await d.tap("Month");
  await d.waitFor("Mon");
  await d.tap("Week");
  await addTask(name, "Add a task");
  await d.waitFor(box(name));
  await deleteTask(name);
  await recover(); // back on the Checklist tab
});

await scenario(
  "editor: / writes the date, [[ links to a note, also inside a pair of brackets, Image opens the picker",
  async () => {
    const target = `E2E tgt ${run}`;
    const page = `E2E writer ${run}`;
    const w = await d.width();
    await d.tap({ desc: "Notes" });
    for (const title of [target, page]) {
      await d.tap({ desc: "New note" });
      await d.tap("Title");
      await d.type(title);
      await sleep(900);
      if (title === target) {
        await d.tap({ desc: "Navigate up" });
        await d.waitFor({ desc: "New note" });
      }
    }
    await d.tapAt(Math.round(w / 2), Math.round(w * 0.65)); // into the body of the note
    await sleep(800);
    // "/date" and Enter writes today's date in words
    await d.type("/date");
    await sleep(500);
    await d.enter();
    const today = new Date().toLocaleDateString("en-US", {
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric",
    });
    await d.waitFor({ contains: today });
    // "[[" and the words of a title, Enter writes the link
    await d.enter();
    await d.type(`[[tgt ${run}`);
    await sleep(600);
    await d.enter();
    await d.waitFor({ contains: `[[${target}]]` });
    // the cursor put inside a pair that is already there: no ]] is left over
    await d.enter();
    await d.type(`[[tgt ${run}]]`);
    await d.key(21);
    await d.key(21);
    await sleep(600);
    await d.enter();
    await sleep(800);
    const text = (await d.dump()).map((n) => n.text).join("\n");
    if (text.includes("]]]]")) throw new Error("the closing brackets were written twice");
    if (text.split(`[[${target}]]`).length < 3) throw new Error("the second link was not written");
    // Image opens the phone's own picture picker
    await d.enter();
    await d.type("/ima");
    await sleep(700);
    await d.tap({ contains: "Add a picture from this device" }); // the Image row of the menu
    await d.waitFor({ contains: "only access the photos you select" }, { ms: 8000 });
    await d.back(); // out of the picker
    await d.waitFor({ desc: "Navigate up" });
    await d.back(); // the keyboard
    await leaveNote();
    await sweep();
  },
);

await scenario("shortcuts: the icon's New note and New task open the right screen", async () => {
  const link = (/** @type {string} */ url) =>
    d.run([
      "shell",
      "am",
      "start",
      "-a",
      "android.intent.action.VIEW",
      "-d",
      url,
      "dev.note.spike",
    ]);
  // New note: a note opens (with its sub-page button); Back lands on the tabs, not on a blank screen
  link("notespike://new-note");
  await d.waitFor({ contains: "Add a sub-page" }, { ms: 15_000 });
  await d.tap({ desc: "Navigate up" });
  await d.waitFor({ desc: "Notes" }, { ms: 10_000 });
  // New task: the quick-add sheet opens with the keyboard, over the tabs
  await d.tap({ desc: "Checklist" });
  link("notespike://quick-add");
  await d.waitFor({ contains: "What needs doing?" }, { ms: 15_000 });
  await d.back(); // the keyboard
  await d.tap({ text: "Cancel" }, 4000).catch(() => d.back());
  await d.waitFor({ desc: "Add a task" });
});

await scenario(
  "notes: a note is made, pinned, coloured, given a sub-page and deleted",
  async () => {
    const title = `E2E note ${run}`;
    const child = `E2E child ${run}`;
    await d.tap({ desc: "Notes" });
    await d.tap({ desc: "New note" });
    await d.tap("Title");
    await d.type(title);
    await sleep(900); // the title is saved shortly after typing
    // the "saved" line can appear and move the button just before the tap: try once more
    await d.tap({ desc: "Add a sub-page" });
    await d.waitFor("Title", { ms: 4000 }).catch(async () => {
      await d.tap({ desc: "Add a sub-page" });
      await d.waitFor("Title");
    });
    await d.tap("Title");
    await d.type(child);
    await sleep(900);
    await d.tap({ desc: "Navigate up" }); // to the parent
    await d.waitFor({ desc: "Navigate up" });
    await d.waitFor({ contains: child }); // the sub-page chip

    await d.tap({ desc: "More" });
    await d.tap({ contains: "Pin to top" });
    await sleep(600);
    await d.tap({ desc: "More" });
    await d.tap({ contains: "Colour and icon" });
    await d.tap({ desc: "teal" });
    await d.tap("Save");
    await d.waitFor({ desc: "teal" }, { gone: true, ms: 6000 }); // the picker has gone

    await leaveNote();
    await d.waitFor("Pinned");
    await d.waitFor({ contains: title });
    // the sub-page is not on the top level, the parent says it has one
    if (await d.see({ contains: `, ${child}` }))
      throw new Error("the sub-page shows on the top level");

    await d.tap({ contains: title });
    await d.tap({ desc: "More" });
    await tapInMenu("Delete");
    await d.tap({ desc: "Delete" }, 3000).catch(() => undefined); // the confirmation, when there is one
    await sleep(800);
    await d.waitFor({ contains: title }, { gone: true });
    // a sub-page goes to the trash with its parent: it is not left at the top level
    await d.tap({ desc: "Notes" });
    if (await d.see({ contains: child })) throw new Error("the sub-page was left behind");
  },
);

await scenario(
  "notes: several are selected with a long press, deleted together and brought back with Undo",
  async () => {
    const a = `E2E sel A ${run}`;
    const b = `E2E sel B ${run}`;
    await d.tap({ desc: "Notes" });
    for (const title of [a, b]) {
      await d.tap({ desc: "New note" });
      await d.tap("Title");
      await d.type(title);
      await sleep(900);
      await d.tap({ desc: "Navigate up" });
      await d.waitFor({ desc: "New note" });
      await d.waitFor({ contains: title });
    }
    await d.longPress({ contains: a });
    await d.waitFor({ starts: "1 selected" });
    await d.tap({ contains: b });
    await d.waitFor({ starts: "2 selected" });
    await d.tap({ desc: "Delete selected" });
    await d.waitFor({ starts: "2 notes moved" }); // the message that offers Undo says it was done
    await d.tap({ desc: "Undo" }, 4000); // the message stays only a few seconds
    await sleep(500);
    await d.waitFor({ contains: a });
    await d.waitFor({ contains: b });
    await sweep();
    // (sweep leaves the app on the Checklist tab)
  },
);

await scenario("search: nothing found offers to drop the filters or to make it", async () => {
  await d.tap({ desc: "Search" });
  await d
    .tap({ desc: "Search notes, tasks, text in images" })
    .catch(() => d.tap({ contains: "Search notes" }));
  await d.type(`zzqx${run} is:pinned`);
  await d.waitFor({ starts: "Nothing found for" });
  await d.waitFor({ contains: "Remove the filters" });
  await d.waitFor({ contains: "Create a note" });
  await d.tap({ contains: "Remove the filters" });
  await d.waitFor({ contains: "Add a task" }); // the chip for the task, now that no filter rules it out
  await d.tap({ desc: "Checklist" });
});

await scenario("search: finds a note by its title", async () => {
  const title = `E2E find ${run}`;
  await d.tap({ desc: "Notes" });
  await d.tap({ desc: "New note" });
  await d.tap("Title");
  await d.type(title);
  await sleep(900);
  await d.tap({ desc: "Navigate up" });
  // the first press may only close the keyboard
  if (await d.see({ desc: "Navigate up" })) await d.tap({ desc: "Navigate up" });
  await d.waitFor({ desc: "New note" });
  await d.tap({ desc: "Search" });
  await d.waitFor({ contains: "Search" });
  await d
    .tap({ desc: "Search notes, tasks, text in images" })
    .catch(() => d.tap({ contains: "Search notes" }));
  await d.type(`find ${run}`);
  await d.waitFor({ contains: title });
  // clean up
  await d.tap({ contains: title });
  await d.tap({ desc: "More" });
  await tapInMenu("Delete");
  await d.tap({ desc: "Delete" }, 3000).catch(() => undefined);
  await sleep(800);
  await recover();
});

await scenario(
  "offline: the banner shows without a connection and goes when it returns",
  async () => {
    d.run(["shell", "cmd", "connectivity", "airplane-mode", "enable"]);
    try {
      await d.waitFor({ starts: "Offline" }, { ms: 60_000 });
      await d.see({ desc: "Retry" }); // the banner offers a retry
    } finally {
      d.run(["shell", "cmd", "connectivity", "airplane-mode", "disable"]);
    }
    await sleep(5000);
    if (await d.see({ starts: "Offline" }))
      await d.tap({ contains: "Retry" }).catch(() => undefined);
    await d.waitFor({ starts: "Offline" }, { gone: true, ms: 90_000 });
  },
);

await scenario("sheets: dragging a sheet down closes it", async () => {
  // a sheet whose content scrolls: its handle is the place to grab
  await d.tap({ desc: "Account" });
  await d.waitFor({ contains: "Appearance" });
  const done = await d.find({ desc: "Done" });
  if (!done) throw new Error("no Done button on the settings sheet");
  await d.swipe(540, done.y1 - 95, 540, done.y1 + 1000, 350);
  await d.waitFor({ contains: "Appearance" }, { gone: true, ms: 6000 });

  // a sheet that does not scroll: any part of it
  await d.tap("Add a task");
  await d.waitFor({ desc: "New task" });
  const field = await d.find({ desc: "New task" });
  if (!field) throw new Error("no field on the quick-add sheet");
  await d.swipe(540, field.y1 - 70, 540, field.y1 + 450, 350);
  await d.waitFor({ desc: "New task" }, { gone: true, ms: 6000 });

  // the note's menu is a modal too: its header is the place to grab
  const title = `E2E menu ${run}`;
  await d.tap({ desc: "Notes" });
  await d.tap({ desc: "New note" });
  await d.tap("Title");
  await d.type(title);
  await sleep(900);
  await d.tap({ desc: "More" });
  await d.waitFor({ contains: "Pin to top" });
  const head = await d.find({ text: title });
  if (!head) throw new Error("the menu does not show the note's title");
  await d.swipe(400, head.y1 + 20, 400, head.y1 + 1100, 350);
  await d.waitFor({ contains: "Pin to top" }, { gone: true, ms: 6000 });
  await d.tap({ desc: "Navigate up" });
  await d.waitFor({ desc: "New note" });
  await deleteNote(title);
});

await scenario(
  "accessibility: every control on the four tabs has something to announce",
  async () => {
    const dpi = d.density();
    const unnamed = [];
    const small = new Set();
    for (const tab of ["Checklist", "Calendar", "Notes", "Search"]) {
      await d.tap({ desc: tab });
      await sleep(1200);
      const found = auditNodes(await d.dump(), dpi);
      unnamed.push(...found.unnamed.map((u) => `${tab}: ${u}`));
      for (const s of found.small) small.add(`${tab}: ${s}`);
    }
    if (small.size > 0)
      console.log(`
      smaller than 36dp (a hint, not a failure): ${[...small].join("; ")}`);
    if (unnamed.length > 0)
      throw new Error(`controls with nothing to announce: ${unnamed.join("; ")}`);
    await d.tap({ desc: "Checklist" });
  },
);

await scenario("settings: the appearance changes at once and is put back", async () => {
  await d.tap({ desc: "Checklist" });
  await d.tap({ desc: "Account" });
  await d.waitFor({ contains: "Appearance" });
  await d.tap({ desc: "Light" }).catch(() => d.tap("Light"));
  await sleep(600);
  await d.tap({ desc: "Dark" }).catch(() => d.tap("Dark"));
  await d.back();
  await d.waitFor("Add a task");
});

await recover().catch(() => undefined);
// nothing of the run stays on the phone (a failure here is a note, not a failed scenario)
await sweep()
  .then(sweepTrash)
  .catch((e) => console.log(`  cleanup skipped: ${e instanceof Error ? e.message : e}`));

const failed = results.filter((r) => r.error);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length > 0 ? 1 : 0);
