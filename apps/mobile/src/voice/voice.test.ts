import { describe, expect, it } from "vitest";
import {
  VoiceController,
  outcomeOfError,
  speechChunks,
  type PermissionState,
  type Recognizer,
  type RecognizerEvents,
} from "./voice";

function fake(
  o: {
    permission?: PermissionState;
    afterRequest?: PermissionState;
    onDevice?: boolean;
    available?: boolean;
  } = {},
) {
  let events: RecognizerEvents | null = null;
  const log: string[] = [];
  let permission = o.permission ?? "undetermined";
  const r: Recognizer = {
    available: () => o.available ?? true,
    permission: () => Promise.resolve(permission),
    requestPermission: () => {
      log.push("request");
      permission = o.afterRequest ?? "granted";
      return Promise.resolve(permission);
    },
    supportsOnDevice: () => o.onDevice ?? false,
    start: (s) => log.push(`start ${s.lang} ${s.onDevice ? "device" : "any"}`),
    stop: () => log.push("stop"),
    abort: () => log.push("abort"),
    on: (e) => {
      events = e;
      return () => {
        events = null;
      };
    },
  };
  const emit = () => events!;
  return { r, log, emit };
}

function controller(f: ReturnType<typeof fake>, o: { consent?: boolean; lang?: "vi" | "en" } = {}) {
  let consent = o.consent ?? true;
  return new VoiceController({
    recognizer: f.r,
    consent: { given: () => consent, give: () => (consent = true) },
    lang: () => o.lang ?? "vi",
  });
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("VoiceController (P7)", () => {
  it("asks for consent first, and nothing is started before it", async () => {
    const f = fake();
    const v = controller(f, { consent: false });
    expect(await v.listen()).toEqual({ kind: "needsConsent" });
    expect(f.log).toEqual([]);
    v.giveConsent();
    const p = v.listen();
    await tick();
    expect(f.log).toEqual(["request", "start vi-VN any"]);
    f.emit().result("xin chào", true);
    f.emit().end();
    expect(await p).toEqual({ kind: "text", text: "xin chào" });
  });

  it("asks for the microphone only at the first use; denied keeps the app usable", async () => {
    const granted = fake({ permission: "granted" });
    const v = controller(granted, { lang: "en" });
    const p = v.listen();
    await tick();
    expect(granted.log).toEqual(["start en-US any"]);
    granted.emit().end();
    expect(await p).toEqual({ kind: "didNotHear" });

    const denied = fake({ afterRequest: "denied" });
    expect(await controller(denied).listen()).toEqual({ kind: "denied" });
    expect(denied.log).toEqual(["request"]);
    const blocked = fake({ permission: "denied" });
    expect(await controller(blocked).listen()).toEqual({ kind: "denied" });
    expect(blocked.log).toEqual([]);
  });

  it("offline: retries on the device's own recognizer, else says a network is needed", async () => {
    const withDevice = fake({ permission: "granted", onDevice: true });
    const v = controller(withDevice);
    const p = v.listen();
    await tick();
    withDevice.emit().error("network");
    withDevice.emit().end();
    await tick();
    withDevice.emit().result("ghi chú", true);
    withDevice.emit().end();
    expect(await p).toEqual({ kind: "text", text: "ghi chú" });
    expect(withDevice.log).toEqual(["start vi-VN any", "start vi-VN device"]);

    const cloudOnly = fake({ permission: "granted" });
    const q = controller(cloudOnly).listen();
    await tick();
    cloudOnly.emit().error("network");
    cloudOnly.emit().end();
    expect(await q).toEqual({ kind: "needsNetwork" });
  });

  it("joins final results, shows partial ones, and keeps words heard before a timeout", async () => {
    const f = fake({ permission: "granted" });
    const partials: string[] = [];
    const v = controller(f);
    const p = v.listen((t) => partials.push(t));
    await tick();
    f.emit().result("mua", false);
    f.emit().result("mua sữa", true);
    f.emit().result("và", false);
    f.emit().error("speech-timeout");
    f.emit().end();
    expect(await p).toEqual({ kind: "text", text: "mua sữa" });
    expect(partials).toEqual(["mua", "mua sữa", "mua sữa và"]);
  });

  it("cancel drops the phrase; a second listen while one runs is refused", async () => {
    const f = fake({ permission: "granted" });
    const v = controller(f);
    const p = v.listen();
    await tick();
    expect(await v.listen()).toEqual({ kind: "busy" });
    f.emit().result("bỏ đi", false);
    v.cancel();
    expect(await p).toEqual({ kind: "cancelled" });
    expect(f.log).toContain("abort");
    expect(v.listening).toBe(false);
  });

  it("maps recognizer errors to what the user is told", () => {
    expect(outcomeOfError("language-not-supported")).toEqual({ kind: "unavailable" });
    expect(outcomeOfError("not-allowed")).toEqual({ kind: "denied" });
    expect(outcomeOfError("no-speech")).toEqual({ kind: "didNotHear" });
  });

  it("an unavailable recognizer is said so, without asking for anything", async () => {
    const f = fake({ available: false });
    expect(await controller(f).listen()).toEqual({ kind: "unavailable" });
    expect(f.log).toEqual([]);
  });
});

describe("speechChunks", () => {
  it("keeps short text whole and cuts long text at sentence ends", () => {
    expect(speechChunks("  Một  câu.  ")).toEqual(["Một câu."]);
    const long = Array.from({ length: 200 }, (_, i) => `Câu số ${i} khá dài một chút.`).join(" ");
    const parts = speechChunks(long, 500);
    expect(parts.every((p) => p.length <= 500)).toBe(true);
    expect(parts.every((p) => p.endsWith("."))).toBe(true);
    expect(parts.join(" ")).toBe(long);
  });

  it("falls back to spaces, then to a hard cut", () => {
    expect(speechChunks("aaa bbb ccc", 5)).toEqual(["aaa", "bbb", "ccc"]);
    expect(speechChunks("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
  });
});
