/**
 * Text in images, for search, read in this browser (nothing is sent anywhere): tesseract.js, loaded
 * from a CDN only when the person turns it on in Settings, because it brings the recognition code
 * and the language data (some 20 MB the first time, then kept by the browser).
 */
import { runOcr, type TextRecognizer } from "../../mobile/src/ocr";
import type { LocalStore } from "../../mobile/src/store";
import { getBlob } from "./storage";

const SCRIPT = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
const FLAG = "note.ocr";

interface Worker {
  recognize(image: Blob): Promise<{ data: { text: string } }>;
}
interface TesseractGlobal {
  createWorker(langs: string): Promise<Worker>;
}

export const ocrEnabled = (): boolean => localStorage.getItem(FLAG) === "1";
export const setOcrEnabled = (on: boolean): void => {
  if (on) localStorage.setItem(FLAG, "1");
  else localStorage.removeItem(FLAG);
};

let loading: Promise<Worker> | null = null;

function worker(): Promise<Worker> {
  loading ??= new Promise<Worker>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT;
    script.onload = () => {
      const T = (window as unknown as { Tesseract?: TesseractGlobal }).Tesseract;
      if (!T) return reject(new Error("tesseract"));
      T.createWorker("eng+vie").then(resolve, reject);
    };
    script.onerror = () => reject(new Error("tesseract script"));
    document.head.append(script);
  }).catch((e: unknown) => {
    loading = null; // try again next time (for example when the network was away)
    throw e;
  });
  return loading;
}

export const webRecognizer: TextRecognizer = {
  recognize: async (key) => {
    const blob = await getBlob(key);
    if (!blob) return "";
    return (await (await worker()).recognize(blob)).data.text;
  },
};

/** Reads the images that wait, a few at a time, shortly after the store changes. */
export function watchOcr(store: LocalStore): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  const tick = () => {
    timer = undefined;
    if (running || !ocrEnabled() || !navigator.onLine) return;
    running = true;
    runOcr(store, webRecognizer)
      .then((n) => {
        if (n > 0) timer ??= setTimeout(tick, 1000); // more may be waiting
      })
      .catch(() => undefined)
      .finally(() => {
        running = false;
      });
  };
  const off = store.subscribe(() => {
    timer ??= setTimeout(tick, 3000);
  });
  timer = setTimeout(tick, 3000);
  return () => {
    off();
    if (timer) clearTimeout(timer);
  };
}
