/**
 * One tab at a time. The database lives in a tab's memory and is saved as one image, so two tabs
 * would each write their own copy over the other's. The tab that was opened last has it: it asks the
 * one before to save and let go (a lock says who has it), and that one then shows a page with a
 * button to take the app back.
 */
import { resolveLanguage, translate } from "../../mobile/src/i18n";

const LOCK = "note-db";
const CHANNEL = "note-tab";
/** Set in a tab that just gave the app away, so its reload shows the page instead of taking it back. */
const MOVED = "note.moved";
/** A tab the browser has frozen cannot answer: after this long the lock is taken from it. */
const ANSWER_MS = 4_000;

/** Waits for the lock and keeps it until `release` is called (or the page goes). */
function hold(options: LockOptions, onLost: () => void): Promise<(() => void) | null> {
  return new Promise((resolve, reject) => {
    navigator.locks
      .request(LOCK, options, (lock) => {
        if (!lock) {
          resolve(null);
          return undefined;
        }
        return new Promise<void>((release) => resolve(release));
      })
      // rejected before it was given (the wait was given up), or later because another tab took it
      .catch((e: unknown) => {
        reject(e);
        onLost();
      });
  });
}

/** Starts this tab again on the page that says the app is in another one. */
export function leaveTab(): void {
  sessionStorage.setItem(MOVED, "1");
  location.reload();
}

/**
 * Takes the app for this tab. False when it was given to another tab and this one should show
 * `showMoved` instead. `letGo` saves everything; it runs when another tab asks for the app.
 */
export async function takeTab(letGo: () => Promise<void>): Promise<boolean> {
  const moved = sessionStorage.getItem(MOVED) !== null;
  sessionStorage.removeItem(MOVED);
  // without locks the check in saveImage still keeps one tab from writing over the other
  if (!("locks" in navigator) || typeof BroadcastChannel === "undefined") return !moved;
  const channel = new BroadcastChannel(CHANNEL);

  let mine = false;
  const onLost = () => {
    if (mine) leaveTab();
  };

  let release = await hold({ ifAvailable: true }, onLost);
  if (!release && moved) return false;
  if (!release) {
    channel.postMessage("let-go");
    const patience = new AbortController();
    const timer = setTimeout(() => patience.abort(), ANSWER_MS);
    release = await hold({ signal: patience.signal }, onLost).catch(() =>
      hold({ steal: true }, onLost),
    );
    clearTimeout(timer);
  }
  mine = true;
  channel.onmessage = () => {
    if (!mine) return;
    mine = false;
    void letGo()
      .catch(() => undefined)
      .finally(() => {
        release?.();
        leaveTab();
      });
  };
  return true;
}

/** The page of a tab that gave the app away. */
export function showMoved(root: HTMLElement): void {
  const lang = resolveLanguage(null, [...navigator.languages]);
  const box = document.createElement("div");
  box.className = "crash";
  const title = document.createElement("h2");
  title.textContent = translate(lang, "tabMovedTitle");
  const text = document.createElement("p");
  text.textContent = translate(lang, "tabMovedText");
  const use = document.createElement("button");
  use.className = "btn";
  use.textContent = translate(lang, "tabMovedUse");
  use.onclick = () => location.reload();
  box.append(title, text, use);
  root.replaceChildren(box);
}
