/**
 * Wrong tone or mark that still spells a real word ("săm" for "sắm"): only the words around it can
 * say which is right, so each line is read with a small model of which Vietnamese syllables follow
 * which (counted from public Vietnamese text, see scripts/vi-lm/README.md). A syllable is swapped for
 * one that differs from it only by its tone or marks, and only when the neighbours make the other
 * one clearly likelier (a fixed cost for every change, so a rare word is not "corrected").
 */
import { LM } from "./vi-lm-data";

const KEEP = 0; // the OCR text is trusted unless the model strongly disagrees
/** How many times likelier (as a log) a swap must be, per swapped syllable. */
export const TUNING = { cost: 9 };

/** The letters of a syllable without its tone and marks (đ stays: it is a different letter). */
export function skeleton(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/Đ/g, "D").normalize("NFC");
}

let UNI: Map<string, number> | null = null;
let BI: Map<string, number> | null = null;
let FIRST: Map<string, number> | null = null;
let BY_SKELETON: Map<string, string[]> | null = null;

function load(): void {
  if (UNI) return;
  UNI = new Map();
  BI = new Map();
  FIRST = new Map();
  BY_SKELETON = new Map();
  for (const e of LM.uni.split(",")) {
    const i = e.lastIndexOf(":");
    const w = e.slice(0, i);
    UNI.set(w, Number(e.slice(i + 1)));
    const k = skeleton(w);
    const list = BY_SKELETON.get(k);
    if (list) list.push(w);
    else BY_SKELETON.set(k, [w]);
  }
  for (const e of LM.bi.split(",")) {
    const i = e.lastIndexOf(":");
    const pair = e.slice(0, i);
    BI.set(pair, Number(e.slice(i + 1)));
    if (pair.startsWith("^ ")) FIRST.set(pair.slice(2), Number(e.slice(i + 1)));
  }
}

const V = 4000; // room for syllables the table has never seen
function logUni(w: string): number {
  return Math.log(((UNI!.get(w) ?? 0) + 0.5) / (LM.total + 0.5 * V));
}

/** log P(w | prev): the pair's count where it was seen, backed off to the syllable's own frequency. */
function logTrans(prev: string, w: string): number {
  const c = BI!.get(prev + " " + w) ?? 0;
  const cp = prev === "^" ? FIRST_TOTAL() : (UNI!.get(prev) ?? 0);
  const lam = cp > 0 ? 0.7 : 0;
  const p = (lam * c) / Math.max(cp, 1) + (1 - lam) * Math.exp(logUni(w));
  return Math.log(p);
}
let FT = -1;
function FIRST_TOTAL(): number {
  if (FT < 0) {
    FT = 0;
    for (const n of FIRST!.values()) FT += n;
  }
  return FT;
}

/** Alternatives for one syllable: itself, then those with the same letters but other tone or marks. */
function alternatives(w: string): string[] {
  const same = BY_SKELETON!.get(skeleton(w)) ?? [];
  const out = [w];
  for (const s of same) if (s !== w) out.push(s);
  return out;
}

/**
 * Chooses the tone and marks of each syllable of a run of syllables (a line with no break such as a
 * number or an English word). Returns the run with the same length.
 */
export function fixRun(run: string[]): string[] {
  load();
  if (run.length === 0) return run;
  const cands = run.map((w) =>
    UNI!.has(w) || BY_SKELETON!.has(skeleton(w)) ? alternatives(w) : [w],
  );
  // Viterbi over the alternatives
  let prevScores: number[] = [];
  const back: number[][] = [];
  cands.forEach((cs, i) => {
    const scores: number[] = [];
    const bp: number[] = [];
    cs.forEach((c, j) => {
      const cost = j === 0 ? KEEP : -TUNING.cost;
      let best = -Infinity;
      let arg = 0;
      if (i === 0) {
        best = logTrans("^", c);
      } else {
        cands[i - 1]!.forEach((p, k) => {
          const s = prevScores[k]! + logTrans(p, c);
          if (s > best) {
            best = s;
            arg = k;
          }
        });
      }
      scores.push(best + cost);
      bp.push(arg);
    });
    prevScores = scores;
    back.push(bp);
  });
  let j = prevScores.indexOf(Math.max(...prevScores));
  const out: string[] = new Array(run.length);
  for (let i = run.length - 1; i >= 0; i--) {
    out[i] = cands[i]![j]!;
    j = back[i]![j]!;
  }
  return out;
}
