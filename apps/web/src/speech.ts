/** Reading a note aloud and dictating into it, with the browser's own speech support. */

export function canRead(): boolean {
  return typeof speechSynthesis !== "undefined";
}

/** Reads text aloud; returns the function that stops it. */
export function readAloud(text: string, lang: "vi" | "en", onEnd: () => void): () => void {
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang === "vi" ? "vi-VN" : "en-US";
  u.onend = onEnd;
  u.onerror = onEnd;
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
  return () => speechSynthesis.cancel();
}

interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult:
    | ((e: {
        resultIndex: number;
        results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
      }) => void)
    | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start(): void;
  stop(): void;
}

function recognitionClass(): (new () => Recognition) | null {
  const w = window as unknown as {
    SpeechRecognition?: new () => Recognition;
    webkitSpeechRecognition?: new () => Recognition;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function canDictate(): boolean {
  return recognitionClass() !== null;
}

/** Listens until stopped; calls onText with each finished phrase. Returns the stop function. */
export function dictate(
  lang: "vi" | "en",
  onText: (text: string) => void,
  onEnd: () => void,
): () => void {
  const Rec = recognitionClass();
  if (!Rec) {
    onEnd();
    return () => undefined;
  }
  const r = new Rec();
  r.lang = lang === "vi" ? "vi-VN" : "en-US";
  r.continuous = true;
  r.interimResults = false;
  r.onresult = (e) => {
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const res = e.results[i];
      if (res?.isFinal && res[0]) onText(res[0].transcript);
    }
  };
  r.onend = onEnd;
  r.onerror = onEnd;
  r.start();
  return () => r.stop();
}
