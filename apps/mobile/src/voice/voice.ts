/**
 * The voice flow (P7), independent of the speech module (src/voice/expo-voice.ts adapts it):
 *  1. Consent (RI9): before the first use the user is told that the phone's speech service may send
 *     audio to its vendor (Google, Apple); nothing is recorded before they agree.
 *  2. Permission (BR9, R6.AC3): the microphone is asked for only now, at the first use; if it is
 *     denied the app says how to allow it and everything else keeps working.
 *  3. Listening in the app's language (vi-VN or en-US, R6.AC5). Offline (R6.AC4): a "network" error
 *     is retried once on the device's own recognizer when it has one; otherwise the user is told a
 *     network is needed.
 */
export type VoiceLang = "vi" | "en";

export type VoiceOutcome =
  | { kind: "text"; text: string }
  | { kind: "needsConsent" }
  | { kind: "denied" }
  | { kind: "needsNetwork" }
  | { kind: "didNotHear" }
  | { kind: "unavailable" }
  | { kind: "cancelled" }
  | { kind: "busy" };

export type PermissionState = "granted" | "denied" | "undetermined";

export interface RecognizerEvents {
  result: (text: string, isFinal: boolean) => void;
  error: (code: string) => void;
  end: () => void;
}

/** The speech recognizer (expo-speech-recognition in the app, a fake in tests). */
export interface Recognizer {
  available(): boolean;
  permission(): Promise<PermissionState>;
  requestPermission(): Promise<PermissionState>;
  supportsOnDevice(): boolean;
  start(o: { lang: string; onDevice: boolean }): void;
  stop(): void;
  abort(): void;
  /** Subscribes to the events; returns the function that unsubscribes. */
  on(events: RecognizerEvents): () => void;
}

export interface VoiceOptions {
  recognizer: Recognizer;
  consent: { given(): boolean; give(): void };
  lang: () => VoiceLang;
}

export const LOCALES: Record<VoiceLang, string> = { vi: "vi-VN", en: "en-US" };

export class VoiceController {
  private running: { onDevice: boolean; cancel: () => void } | null = null;

  constructor(private readonly o: VoiceOptions) {}

  /** The user agreed to the speech notice (call, then listen again). */
  giveConsent(): void {
    this.o.consent.give();
  }

  get listening(): boolean {
    return this.running !== null;
  }

  /**
   * Listens for one phrase. onPartial gets the words heard so far (for display). Resolves with the
   * final text, or with why there is none.
   */
  async listen(onPartial?: (text: string) => void): Promise<VoiceOutcome> {
    if (this.running) return { kind: "busy" };
    if (!this.o.consent.given()) return { kind: "needsConsent" };
    const r = this.o.recognizer;
    if (!r.available()) return { kind: "unavailable" };
    let permission = await r.permission();
    if (permission === "undetermined") permission = await r.requestPermission();
    if (permission !== "granted") return { kind: "denied" };
    const first = await this.once(false, onPartial);
    if (first.kind === "needsNetwork" && r.supportsOnDevice()) return this.once(true, onPartial);
    return first;
  }

  /** Stops listening; what was heard so far is kept. */
  stop(): void {
    this.o.recognizer.stop();
  }

  /** Stops listening and drops what was heard. */
  cancel(): void {
    this.running?.cancel();
  }

  private once(onDevice: boolean, onPartial?: (text: string) => void): Promise<VoiceOutcome> {
    const r = this.o.recognizer;
    return new Promise<VoiceOutcome>((resolve) => {
      let finalText = "";
      let partial = "";
      let outcome: VoiceOutcome | null = null;
      const finish = (o: VoiceOutcome) => {
        if (!this.running) return;
        this.running = null;
        off();
        resolve(o);
      };
      const off = r.on({
        result: (text, isFinal) => {
          if (isFinal) finalText = `${finalText} ${text}`.trim();
          else partial = text;
          onPartial?.(isFinal ? finalText : `${finalText} ${partial}`.trim());
        },
        error: (code) => {
          outcome = outcomeOfError(code);
        },
        end: () => {
          const text = finalText || partial;
          if (outcome && !(outcome.kind === "didNotHear" && text)) finish(outcome);
          else if (text) finish({ kind: "text", text });
          else finish({ kind: "didNotHear" });
        },
      });
      this.running = {
        onDevice,
        cancel: () => {
          r.abort();
          finish({ kind: "cancelled" });
        },
      };
      try {
        r.start({ lang: LOCALES[this.o.lang()], onDevice });
      } catch {
        finish({ kind: "unavailable" });
      }
    });
  }
}

/** What an error of the recognizer means for the user (codes of the Web Speech API). */
export function outcomeOfError(code: string): VoiceOutcome {
  switch (code) {
    case "network":
      return { kind: "needsNetwork" };
    case "not-allowed":
      return { kind: "denied" };
    case "no-speech":
    case "speech-timeout":
      return { kind: "didNotHear" };
    case "aborted":
      return { kind: "cancelled" };
    case "busy":
      return { kind: "busy" };
    default:
      return { kind: "unavailable" }; // language-not-supported, service-not-allowed, audio-capture, ...
  }
}

/**
 * Text cut into pieces short enough for the speech engine (Android limits one call to about 4000
 * characters), at sentence ends where possible, otherwise at spaces.
 */
export function speechChunks(text: string, max = 3000): string[] {
  const out: string[] = [];
  let rest = text.replace(/\s+/g, " ").trim();
  while (rest.length > max) {
    const window = rest.slice(0, max);
    const sentence = Math.max(
      window.lastIndexOf(". "),
      window.lastIndexOf("! "),
      window.lastIndexOf("? "),
    );
    const space = window.lastIndexOf(" ");
    const cut = sentence > max / 2 ? sentence + 1 : space > 0 ? space : max;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}
