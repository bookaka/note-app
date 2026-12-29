/**
 * Message types and validation for the two boundaries in the P1 spike:
 *  - the bridge between the React Native layer and the editor web view;
 *  - the throwaway dev sync server protocol.
 * Everything here is PROVISIONAL (rules PB1, PB2).
 *
 * Yjs updates and state vectors travel as base64 strings.
 */

/** Largest accepted base64 payload (characters). Generous for the spike; real limits come later. */
export const MAX_PAYLOAD_CHARS = 8 * 1024 * 1024;
/** Largest text a dictation or insert command may carry. */
export const MAX_INSERT_TEXT_CHARS = 10_000;
/** Largest image uri a command may carry. */
export const MAX_URI_CHARS = 2048;

/** Longest file name shown on a file chip. */
export const MAX_FILE_LABEL_CHARS = 300;

export type InsertCommand =
  | { name: "insertText"; text: string }
  | { name: "insertImage"; uri: string }
  // P6: a file chip, a link to att:<id> showing the label.
  | { name: "insertFile"; id: string; label: string }
  // Markdown text, put in at the cursor as headings, lists, checklists, code and so on.
  | { name: "insertMarkdown"; markdown: string };

/** The longest Markdown text taken in one go (a pasted or imported file). */
export const MAX_MARKDOWN_CHARS = 1_000_000;

export type BridgeMessage =
  | { type: "ready" }
  | { type: "init"; state: string }
  | { type: "update"; update: string }
  | { type: "command"; command: InsertCommand }
  | { type: "metrics"; loadMs?: number; docChars?: number }
  // P6 attachments. Web view -> app: show the image att:<id> / open the file att:<id>.
  | { type: "needAsset"; id: string }
  | { type: "openAsset"; id: string }
  // Web version. Web view -> page: a file was pasted or dropped into the note (name, type, base64
  // bytes); the person clicked the image att:<id> to see it larger.
  | { type: "pasteFile"; name: string; mime: string; data: string }
  | { type: "viewImage"; id: string }
  // App -> web view: the image to show for att:<id> (a data: URI of an image), "" if unavailable.
  | { type: "asset"; id: string; uri: string }
  // P11 live cursors. Web view -> app: this editor's selection (JSON of two Yjs relative
  // positions), null when the editor lost focus. App -> web view: the other people's cursors.
  | { type: "cursor"; cursor: string | null }
  | { type: "cursors"; cursors: RemoteCursor[] }
  // P14. App -> web view: the colors of the app's theme (the page follows light and dark).
  | { type: "theme"; theme: EditorTheme }
  // App -> web view: the time of the checklist items that have a task, shown at the end of each.
  | { type: "taskBadges"; badges: TaskBadge[] }
  // Web view -> app: the person tapped the clock of a checklist item (key = its stable Yjs id).
  | { type: "scheduleItem"; key: string; text: string }
  // App -> web view: scroll to a checklist item and point it out (the note was opened from its task).
  | { type: "showItem"; key: string }
  // App -> web view: the language of the slash menu ("vi" or "en").
  | { type: "locale"; lang: "vi" | "en" }
  // App -> web view: the titles of the other notes, for the [[ menu that links to a note.
  | { type: "noteTitles"; titles: string[] }
  // Web view -> app: the person clicked a [[Title]] link in the text: open (or offer) that note.
  | { type: "openNoteLink"; title: string }
  // Web view -> app: the person chose "Image" or "Camera" in the / menu (the app opens its own
  // picker or the camera; no source means the picker).
  | { type: "pickImage"; source?: "camera" | "library" }
  // App -> web view: send the note as Markdown. Web view -> app: here it is.
  | { type: "getMarkdown" }
  | { type: "markdown"; markdown: string };

/** The colors the page uses, as CSS colors (validated: hex or rgb/rgba only). */
export interface EditorTheme {
  dark: boolean;
  bg: string;
  text: string;
  muted: string;
  accent: string;
  accentSoft: string;
  hairline: string;
  fill: string;
  surface: string;
  glass: string;
}

/** The time shown at the end of a checklist item. */
export interface TaskBadge {
  key: string;
  label: string;
  /** The reminder, in words ("15 min before"), when there is one. */
  remind?: string;
  tone: "accent" | "danger" | "done";
}

const CSS_COLOR = /^(#[0-9a-fA-F]{3,8}|rgba?\(\s*[\d.]+\s*(,\s*[\d.]+\s*){2,3}\))$/;
const ITEM_KEY = /^\d{1,12}:\d{1,12}$/;
const THEME_COLORS = [
  "bg",
  "text",
  "muted",
  "accent",
  "accentSoft",
  "hairline",
  "fill",
  "surface",
  "glass",
] as const;
const MAX_BADGES = 500;
const MAX_NOTE_TITLES = 2000;
const MAX_TITLE_CHARS = 200;

/** Another person's cursor shown in the editor (P11). */
export interface RemoteCursor {
  id: string;
  name: string;
  color: string;
  cursor: string;
}

/** Longest cursor JSON accepted (two relative positions are ~150 characters). */
export const MAX_CURSOR_CHARS = 400;
const MAX_CURSORS = 20;
const COLOR = /^#[0-9a-f]{6}$/i;

const ATTACHMENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The attachment id of an `att:<id>` reference, or null. */
export function attachmentRef(uri: string): string | null {
  const m = /^att:([0-9a-f-]{36})$/.exec(uri);
  return m && ATTACHMENT_ID.test(m[1]!) ? m[1]! : null;
}

const IMAGE_DATA_URI = /^data:image\/(jpeg|png|gif|webp);base64,[A-Za-z0-9+/]*={0,2}$/;

/** Messages between a client and the dev sync server. */
export type ServerMessage =
  | { type: "sv"; data: string } // a state vector: "tell me what I am missing"
  | { type: "update"; data: string }; // a Yjs update

export type ParseResult<T> = { ok: true; message: T } | { ok: false; reason: string };

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBase64Payload(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_PAYLOAD_CHARS &&
    value.length % 4 === 0 &&
    BASE64.test(value)
  );
}

function fail<T>(reason: string): ParseResult<T> {
  return { ok: false, reason };
}

function parseCommand(value: unknown): InsertCommand | string {
  if (!isRecord(value)) return "command must be an object";
  if (value.name === "insertText") {
    if (typeof value.text !== "string") return "insertText needs a text string";
    if (value.text.length > MAX_INSERT_TEXT_CHARS) return "insertText text is too long";
    return { name: "insertText", text: value.text };
  }
  if (value.name === "insertImage") {
    if (typeof value.uri !== "string") return "insertImage needs a uri string";
    if (value.uri.length > MAX_URI_CHARS) return "insertImage uri is too long";
    return { name: "insertImage", uri: value.uri };
  }
  if (value.name === "insertFile") {
    if (typeof value.id !== "string" || !ATTACHMENT_ID.test(value.id))
      return "insertFile needs an attachment id";
    if (typeof value.label !== "string" || value.label.length > MAX_FILE_LABEL_CHARS)
      return "insertFile needs a label";
    return { name: "insertFile", id: value.id, label: value.label };
  }
  if (value.name === "insertMarkdown") {
    if (typeof value.markdown !== "string" || value.markdown.length > MAX_MARKDOWN_CHARS)
      return "insertMarkdown needs a markdown string";
    return { name: "insertMarkdown", markdown: value.markdown };
  }
  return "unknown command";
}

/** Validate a message that arrived over the RN <-> web view bridge. Never throws. */
export function parseBridgeMessage(raw: unknown): ParseResult<BridgeMessage> {
  if (!isRecord(raw)) return fail("message must be an object");
  switch (raw.type) {
    case "ready":
      return { ok: true, message: { type: "ready" } };
    case "init":
      if (!isBase64Payload(raw.state)) return fail("init needs a valid base64 state");
      return { ok: true, message: { type: "init", state: raw.state } };
    case "update":
      if (!isBase64Payload(raw.update)) return fail("update needs a valid base64 update");
      return { ok: true, message: { type: "update", update: raw.update } };
    case "command": {
      const command = parseCommand(raw.command);
      if (typeof command === "string") return fail(command);
      return { ok: true, message: { type: "command", command } };
    }
    case "metrics": {
      const { loadMs, docChars } = raw;
      if (loadMs !== undefined && typeof loadMs !== "number")
        return fail("loadMs must be a number");
      if (docChars !== undefined && typeof docChars !== "number") {
        return fail("docChars must be a number");
      }
      const message: BridgeMessage = { type: "metrics" };
      if (typeof loadMs === "number") message.loadMs = loadMs;
      if (typeof docChars === "number") message.docChars = docChars;
      return { ok: true, message };
    }
    case "needAsset":
    case "openAsset":
      if (typeof raw.id !== "string" || !ATTACHMENT_ID.test(raw.id))
        return fail(`${raw.type} needs an attachment id`);
      return { ok: true, message: { type: raw.type, id: raw.id } };
    case "openNoteLink":
      if (
        typeof raw.title !== "string" ||
        raw.title.trim() === "" ||
        raw.title.length > 200 ||
        /[\n[\]]/.test(raw.title)
      )
        return fail("openNoteLink needs a title of 1 to 200 characters without brackets");
      return { ok: true, message: { type: "openNoteLink", title: raw.title } };
    case "viewImage":
      if (typeof raw.id !== "string" || !ATTACHMENT_ID.test(raw.id))
        return fail("viewImage needs an attachment id");
      return { ok: true, message: { type: "viewImage", id: raw.id } };
    case "pasteFile":
      if (
        typeof raw.name !== "string" ||
        raw.name.length > 255 ||
        typeof raw.mime !== "string" ||
        raw.mime.length > 100 ||
        !isBase64Payload(raw.data)
      )
        return fail("pasteFile needs a name, a type and base64 data");
      return {
        ok: true,
        message: { type: "pasteFile", name: raw.name, mime: raw.mime, data: raw.data },
      };
    case "asset":
      if (typeof raw.id !== "string" || !ATTACHMENT_ID.test(raw.id))
        return fail("asset needs an attachment id");
      if (
        typeof raw.uri !== "string" ||
        raw.uri.length > MAX_PAYLOAD_CHARS ||
        (raw.uri !== "" && !IMAGE_DATA_URI.test(raw.uri))
      )
        return fail("asset needs an image data URI or an empty string");
      return { ok: true, message: { type: "asset", id: raw.id, uri: raw.uri } };
    case "cursor":
      if (
        raw.cursor !== null &&
        (typeof raw.cursor !== "string" || raw.cursor.length > MAX_CURSOR_CHARS)
      )
        return fail("cursor needs a short string or null");
      return { ok: true, message: { type: "cursor", cursor: raw.cursor } };
    case "cursors": {
      if (!Array.isArray(raw.cursors) || raw.cursors.length > MAX_CURSORS)
        return fail("cursors needs a short list");
      const cursors: RemoteCursor[] = [];
      for (const c of raw.cursors as unknown[]) {
        if (
          !isRecord(c) ||
          typeof c.id !== "string" ||
          c.id.length > 64 ||
          typeof c.name !== "string" ||
          c.name.length > 254 ||
          typeof c.color !== "string" ||
          !COLOR.test(c.color) ||
          typeof c.cursor !== "string" ||
          c.cursor.length > MAX_CURSOR_CHARS
        )
          return fail("a cursor is malformed");
        cursors.push({ id: c.id, name: c.name, color: c.color, cursor: c.cursor });
      }
      return { ok: true, message: { type: "cursors", cursors } };
    }
    case "theme": {
      const t = raw.theme;
      if (!isRecord(t) || typeof t.dark !== "boolean") return fail("theme needs a dark flag");
      const out: Record<string, string> = {};
      for (const k of THEME_COLORS) {
        const v = t[k];
        if (typeof v !== "string" || !CSS_COLOR.test(v))
          return fail(`theme color ${k} is not a color`);
        out[k] = v;
      }
      return {
        ok: true,
        message: { type: "theme", theme: { dark: t.dark, ...out } as unknown as EditorTheme },
      };
    }
    case "locale":
      if (raw.lang !== "vi" && raw.lang !== "en") return fail("locale needs vi or en");
      return { ok: true, message: { type: "locale", lang: raw.lang } };
    case "pickImage":
      if (raw.source === undefined) return { ok: true, message: { type: "pickImage" } };
      if (raw.source !== "camera" && raw.source !== "library")
        return fail("pickImage needs camera or library");
      return { ok: true, message: { type: "pickImage", source: raw.source } };
    case "noteTitles": {
      if (!Array.isArray(raw.titles) || raw.titles.length > MAX_NOTE_TITLES)
        return fail("titles needs a list of titles");
      const titles: string[] = [];
      for (const title of raw.titles) {
        if (typeof title !== "string" || title.length > MAX_TITLE_CHARS)
          return fail("a title is too long or not text");
        titles.push(title);
      }
      return { ok: true, message: { type: "noteTitles", titles } };
    }
    case "getMarkdown":
      return { ok: true, message: { type: "getMarkdown" } };
    case "markdown":
      if (typeof raw.markdown !== "string" || raw.markdown.length > MAX_MARKDOWN_CHARS)
        return fail("markdown needs a markdown string");
      return { ok: true, message: { type: "markdown", markdown: raw.markdown } };
    case "taskBadges": {
      if (!Array.isArray(raw.badges) || raw.badges.length > MAX_BADGES)
        return fail("badges needs a short list");
      const badges: TaskBadge[] = [];
      for (const b of raw.badges as unknown[]) {
        if (
          !isRecord(b) ||
          typeof b.key !== "string" ||
          !ITEM_KEY.test(b.key) ||
          typeof b.label !== "string" ||
          b.label.length > 60 ||
          (b.remind !== undefined && (typeof b.remind !== "string" || b.remind.length > 40)) ||
          (b.tone !== "accent" && b.tone !== "danger" && b.tone !== "done")
        )
          return fail("a badge is malformed");
        badges.push({
          key: b.key,
          label: b.label,
          ...(typeof b.remind === "string" ? { remind: b.remind } : {}),
          tone: b.tone,
        });
      }
      return { ok: true, message: { type: "taskBadges", badges } };
    }
    case "showItem":
      if (typeof raw.key !== "string" || !ITEM_KEY.test(raw.key))
        return fail("showItem needs an item key");
      return { ok: true, message: { type: "showItem", key: raw.key } };
    case "scheduleItem":
      if (typeof raw.key !== "string" || !ITEM_KEY.test(raw.key))
        return fail("scheduleItem needs an item key");
      if (typeof raw.text !== "string" || raw.text.length > 2000)
        return fail("scheduleItem needs short text");
      return { ok: true, message: { type: "scheduleItem", key: raw.key, text: raw.text } };
    default:
      return fail("unknown message type");
  }
}

/** Validate a message received by the dev sync server or its client. Never throws. */
export function parseServerMessage(raw: unknown): ParseResult<ServerMessage> {
  if (!isRecord(raw)) return fail("message must be an object");
  if (raw.type !== "sv" && raw.type !== "update") return fail("unknown message type");
  if (!isBase64Payload(raw.data)) return fail("data must be a valid base64 payload");
  return { ok: true, message: { type: raw.type, data: raw.data } };
}
