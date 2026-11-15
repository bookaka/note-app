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

export type InsertCommand =
  { name: "insertText"; text: string } | { name: "insertImage"; uri: string };

export type BridgeMessage =
  | { type: "ready" }
  | { type: "init"; state: string }
  | { type: "update"; update: string }
  | { type: "command"; command: InsertCommand }
  | { type: "metrics"; loadMs?: number; docChars?: number };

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
