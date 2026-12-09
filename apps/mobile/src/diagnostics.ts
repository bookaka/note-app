/**
 * A crash log that stays on the device: the last errors the app caught, kept in a setting so they
 * survive the crash that caused them. Nothing is sent anywhere; in Settings the person can copy a
 * report and send it themselves. Messages are cut short and emails and tokens are taken out; a message can
 * still quote a little of what the app was reading, so the person should read a report before sending it.
 */
import type { SettingKey } from "./store";

export interface DiagEntry {
  at: number;
  kind: "error" | "warn";
  message: string;
  stack?: string;
}

/** The part of the store this needs. */
export interface DiagStore {
  getSetting(key: SettingKey): string | null;
  setSetting(key: SettingKey, value: string): void;
}

const KEY: SettingKey = "diagnostics";
export const MAX_ENTRIES = 20;
const MAX_MESSAGE = 300;
const MAX_STACK = 900;

/** Takes emails, bearer tokens and long token-like strings out of a text. */
export function redact(text: string): string {
  return text
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "<email>")
    .replace(/Bearer\s+[\w.~+/=-]+/gi, "Bearer <token>")
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, "<token>")
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, "<token>");
}

/** Browser notices that are not failures (a resize observer that had to wait a frame). */
function isNoise(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return /^ResizeObserver loop/.test(text);
}

export function readLog(store: DiagStore): DiagEntry[] {
  try {
    const raw = store.getSetting(KEY);
    if (!raw) return [];
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    return list.filter(
      (e): e is DiagEntry =>
        typeof e === "object" &&
        e !== null &&
        typeof (e as DiagEntry).at === "number" &&
        typeof (e as DiagEntry).message === "string",
    );
  } catch {
    return [];
  }
}

/** Adds an error to the log. It never throws: a failing log must not make a failure worse. */
export function record(
  store: DiagStore,
  kind: DiagEntry["kind"],
  error: unknown,
  now = Date.now(),
): void {
  try {
    if (isNoise(error)) return;
    const e = error instanceof Error ? error : new Error(String(error));
    const entry: DiagEntry = {
      at: now,
      kind,
      message: redact(`${e.name}: ${e.message}`).slice(0, MAX_MESSAGE),
      ...(e.stack ? { stack: redact(e.stack).slice(0, MAX_STACK) } : {}),
    };
    const log = readLog(store);
    const last = log[log.length - 1];
    // the same error again and again (a render loop) is one line, not twenty
    if (last && last.message === entry.message) log.pop();
    log.push(entry);
    store.setSetting(KEY, JSON.stringify(log.slice(-MAX_ENTRIES)));
  } catch {
    // nothing more can be done
  }
}

export function clearLog(store: DiagStore): void {
  try {
    store.setSetting(KEY, "[]");
  } catch {
    // nothing more can be done
  }
}

export interface ReportInfo {
  app: string;
  platform: string;
  language: string;
  notes: number;
  tasks: number;
  sync: string;
}

/** The text a person copies and sends: the environment, then the errors, newest last. */
export function buildReport(info: ReportInfo, log: DiagEntry[]): string {
  const head = [
    `App ${info.app} on ${info.platform} · language ${info.language}`,
    `${info.notes} notes · ${info.tasks} tasks · sync ${info.sync}`,
  ];
  if (log.length === 0) return [...head, "", "No errors recorded."].join("\n");
  const body = log.map(
    (e) =>
      `[${new Date(e.at).toISOString()}] ${e.kind}: ${e.message}${e.stack ? `\n${e.stack}` : ""}`,
  );
  return [...head, "", ...body].join("\n");
}

/** The report for this device, from the store (the app and the web both call it). */
export function reportFor(
  store: DiagStore & { listNotes(p: { kind: "all" }): unknown[]; listTasks(): unknown[] },
  env: { app: string; platform: string; language: string; sync: string },
): string {
  return buildReport(
    {
      ...env,
      notes: store.listNotes({ kind: "all" }).length,
      tasks: store.listTasks().length,
    },
    readLog(store),
  );
}
