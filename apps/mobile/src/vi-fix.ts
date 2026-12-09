/**
 * Repairs for text read from a photo of Vietnamese writing (ML Kit's Latin model has no Vietnamese
 * model: it drops or swaps the marks, writing "gạo" as "glo" and "sắm" as "sIm", and "đ" as "d").
 *
 * Everything here is conservative and offline: a word is only changed when it is NOT a Vietnamese
 * syllable, it holds a character a Vietnamese word never has in that place (or lacks a vowel), and
 * exactly one valid syllable is within one swap or one missing vowel (a tie is broken only by a
 * short list of very common syllables). Real syllables, English words, numbers and codes are left
 * alone, so English text is never touched by accident.
 */

import { fixRun } from "./vi-tone";

const TONED: Record<string, string> = {
  a: "aàáảãạ",
  ă: "ăằắẳẵặ",
  â: "âầấẩẫậ",
  e: "eèéẻẽẹ",
  ê: "êềếểễệ",
  i: "iìíỉĩị",
  o: "oòóỏõọ",
  ô: "ôồốổỗộ",
  ơ: "ơờớởỡợ",
  u: "uùúủũụ",
  ư: "ưừứửữự",
  y: "yỳýỷỹỵ",
};
const VOWEL_OF = new Map<string, { base: string; tone: number }>();
for (const [base, forms] of Object.entries(TONED)) {
  [...forms].forEach((c, tone) => VOWEL_OF.set(c, { base, tone }));
}
const ALL_VOWELS = [...VOWEL_OF.keys()];
/** What a stand-in char replaces: a vowel that carries a mark or a tone (a bare "a" is never misread as "l"). */
const MARKED_VOWELS = ALL_VOWELS.filter((c) => !"aeiouy".includes(c));

const ONSETS = [
  "",
  "b",
  "c",
  "ch",
  "d",
  "đ",
  "g",
  "gh",
  "gi",
  "h",
  "k",
  "kh",
  "l",
  "m",
  "n",
  "ng",
  "ngh",
  "nh",
  "p",
  "ph",
  "qu",
  "r",
  "s",
  "t",
  "th",
  "tr",
  "v",
  "x",
];
const OPEN = (
  "a e ê i o ô ơ u ư y ai ao au ay âu ây eo êu ia iu oa oe oi ôi ơi ua ưa ui ưi ưu uê uy " +
  "iêu yêu oai oay oao uây uôi ươi ươu"
).split(" ");
const CLOSED: Record<string, string> = {
  c: "a ă â o ô u ư iê uô ươ oa oă e",
  ch: "a ê i",
  m: "a ă â e ê i iê o ô ơ u uô ươ yê",
  n: "a ă â e ê i iê o ô ơ u uô uâ uê uyê oa oă yê ươ",
  ng: "a ă â e o ô u ư iê uô ươ oa oă uâ",
  nh: "a ê i oa uy uê uyê",
  p: "a ă â e ê i iê o ô ơ u uô ươ",
  t: "a ă â e ê i iê o ô ơ u ư uô ươ oa oă uâ uê uyê yê",
};

/** Index (in the nucleus) of the vowel that carries the tone mark. */
function toneIndex(nucleus: string, hasCoda: boolean): number {
  const v = [...nucleus];
  const marked = v.map((c, i) => ({ c, i })).filter(({ c }) => "ăâêôơư".includes(c));
  if (marked.length) return marked[marked.length - 1]!.i;
  if (v.length === 1) return 0;
  if (v.length === 3) return 1;
  if (hasCoda) return 1;
  return ["oa", "oe", "uy"].includes(nucleus) ? 1 : 0;
}

function withTone(nucleus: string, at: number, tone: number): string {
  const v = [...nucleus];
  const f = TONED[v[at]!];
  if (f) v[at] = [...f][tone]!;
  return v.join("");
}

let SYLLABLES: Set<string> | null = null;
export function syllables(): Set<string> {
  if (SYLLABLES) return SYLLABLES;
  const out = new Set<string>();
  for (const on of ONSETS) {
    for (const r of OPEN) {
      const at = toneIndex(r, false);
      for (let t = 0; t < 6; t++) out.add(on + withTone(r, at, t));
    }
    for (const [coda, list] of Object.entries(CLOSED)) {
      const stop = "ptc".includes(coda[0]!) && coda !== "ng" && coda !== "nh";
      for (const r of list.split(" ")) {
        const at = toneIndex(r, true);
        for (let t = 0; t < 6; t++) {
          if (stop && t !== 2 && t !== 5) continue;
          out.add(on + withTone(r, at, t) + coda);
        }
      }
    }
  }
  // "gì", "gìn" and "gi" + i spell the onset and the vowel with one i
  for (const t of "iìíỉĩị") {
    out.add("g" + t);
    out.add("g" + t + "n");
  }
  return (SYLLABLES = out);
}

/** The most common syllables: used only to break a tie between equally close candidates. */
const COMMON = new Set(
  (
    "là và của có không một những được cho với các này khi để trong người đã tôi ông bà anh chị em " +
    "mẹ ba bố con nhà đi đến về làm ăn uống mua bán gọi điện thoại nhắn tin họp hẹn gặp đọc viết " +
    "học dạy nghỉ ngủ chơi chạy xem nghe nói hỏi trả lời cần phải muốn thích yêu nhớ quên biết " +
    "hiểu thấy tìm lấy đưa gửi nhận mở đóng tắt bật sửa xóa thêm bớt đổi chọn thử chờ đợi " +
    "ngày tháng năm tuần giờ phút sáng trưa chiều tối đêm hôm nay mai qua sau trước lúc thứ hai " +
    "ba tư sáu bảy tám chín mười trăm nghìn ngàn triệu đồng tiền giá rẻ đắt tổng cộng thành " +
    "gạo trứng gà vịt heo bò cá thịt rau củ quả trái cây nước mắm muối đường sữa cà phê trà bia " +
    "rượu cơm phở bún bánh mì xôi chè kem nướng chiên xào luộc nấu hầm kho thơm ngon nóng lạnh " +
    "việc công ty khách hàng sản phẩm dự án báo cáo kế hoạch ý tưởng ghi chú danh sách lịch " +
    "nộp gửi duyệt kiểm tra xong chưa rồi còn thêm nữa cũng đều rất quá lắm hơn nhất bao nhiêu " +
    "sao đâu nào gì ai tại ở trên dưới giữa ngoài bên cạnh gần xa lớn nhỏ cao thấp dài ngắn " +
    "mới cũ tốt xấu đẹp hay dở vui buồn mệt khỏe bệnh thuốc bác sĩ khám răng đau uống tái " +
    "xe máy tàu vé bay đường phố quận phường thành phố nhà trọ chủ thuê tăng giảm trả thuế " +
    "tháng này kia đó ấy đây thầy cô bạn mẹ ông nội ngoại chú dì cậu mợ cháu quà sinh nhật " +
    "kiêng cay ngọt chua mặn đắng thức dậy chuẩn bị thuyết trình lịch sử việt nam bài tập " +
    "chương đọc nhà quán hà nội sài gòn đà nẵng huế hương thìn lò số liên hệ mở cửa từ " +
    "nhắc vị trí thời gian đồng bộ nhanh nhẹ nhàng hỗ trợ tiếng dấu đầy đủ ứng dụng " +
    "đặt đạt đột đắt cà bữa ăn ngày hai lần tới tuần thơm gừng hành quế hồi thảo quả nêm vừa nhóm lúc giờ"
  ).split(" "),
);

const VN_CHARS = new Set([..."abcdefghijklmnopqrstuvwxyzđ", ...ALL_VOWELS]);
function casing(from: string, to: string): string {
  if (from.length > 1 && from === from.toUpperCase()) return to.toUpperCase();
  if (from[0] !== from[0]!.toLowerCase()) return to[0]!.toUpperCase() + to.slice(1);
  return to;
}

function isLetters(w: string): boolean {
  return /^\p{L}+$/u.test(w);
}

function foreign(c: string): boolean {
  return !VN_CHARS.has(c.toLowerCase());
}

/** Places where ML Kit put a stand-in for a vowel with marks: a stray letter, an "l", a capital inside a word. */
function suspects(word: string): number[] {
  const out: number[] = [];
  [...word].forEach((c, i) => {
    const lone = c === c.toLowerCase();
    if (foreign(c) || c === "l" || (i > 0 && !lone && c !== "l")) out.push(i);
  });
  return out;
}

/** Candidate syllables for an invalid word, grouped by how much was changed. */
function candidates(word: string): string[][] {
  const all = syllables();
  const chars = [...word.toLowerCase().normalize("NFC")];
  const one = new Set<string>();
  const two = new Set<string>();
  const susp = suspects(word);
  if (susp.length > 3) return [[], []];
  // swap one suspect char for a vowel with its marks
  for (const i of susp) {
    for (const v of MARKED_VOWELS) {
      const s = chars.slice();
      s[i] = v;
      const j = s.join("");
      if (all.has(j)) one.add(j);
    }
  }
  // a vowel was dropped: put one back
  if (chars.length >= 3 && chars.length <= 6) {
    for (let i = 0; i <= chars.length; i++) {
      for (const v of ALL_VOWELS) {
        const j = chars.slice(0, i).join("") + v + chars.slice(i).join("");
        if (all.has(j)) two.add(j);
      }
    }
  }
  // swap two suspect chars
  if (susp.length >= 2 && susp.length <= 3) {
    for (let a = 0; a < susp.length; a++) {
      for (let b = a + 1; b < susp.length; b++) {
        for (const va of MARKED_VOWELS) {
          for (const vb of MARKED_VOWELS) {
            const s = chars.slice();
            s[susp[a]!] = va;
            s[susp[b]!] = vb;
            const j = s.join("");
            if (all.has(j)) two.add(j);
          }
        }
      }
    }
  }
  return [[...one], [...two]];
}

function pick(list: string[]): string | null {
  if (list.length === 1) return list[0]!;
  const common = list.filter((c) => COMMON.has(c));
  if (common.length === 1) return common[0]!;
  return null;
}

/** One word: a valid syllable, English, a number or a code is returned as it came. */
export function fixWord(word: string): string {
  if (!isLetters(word) || word.length > 8 || word.length < 2) return word;
  const lower = word.toLowerCase().normalize("NFC");
  if (syllables().has(lower)) return word;
  const [one = [], two = []] = candidates(word);
  const best = pick(one) ?? (one.length === 0 ? pick(two) : null);
  return best ? casing(word, best) : word;
}

/** "35.000d" is "35.000đ": a price with a thousands separator, then a lone d. */
function fixCurrency(line: string): string {
  return line.replace(/(\d[.,]\d{3}(?:[.,]\d{3})*)\s?d(?![\p{L}\d])/gu, "$1đ");
}

/**
 * Re-picks the tone and marks of each run of real syllables by their neighbours ("mua săm" is
 * "mua sắm"). A number, an English word or anything that is not a syllable ends a run.
 */
export function fixTones(line: string): string {
  const parts = line.split(/(\p{L}+)/u); // odd entries are words, even are what lies between
  const runs: { at: number[]; words: string[] }[] = [];
  let cur: { at: number[]; words: string[] } | null = null;
  parts.forEach((p, i) => {
    if (i % 2 === 0) {
      if (cur && !/^[ ,:]*$/.test(p)) cur = null; // a stop other than a space or comma ends the run
      return;
    }
    const lower = p.toLowerCase().normalize("NFC");
    if (!syllables().has(lower)) {
      cur = null;
      return;
    }
    if (!cur) runs.push((cur = { at: [], words: [] }));
    cur.at.push(i);
    cur.words.push(lower);
  });
  for (const run of runs) {
    const fixed = fixRun(run.words);
    run.at.forEach((i, k) => {
      if (fixed[k] !== run.words[k]) parts[i] = casing(parts[i]!, fixed[k]!);
    });
  }
  return parts.join("");
}

/** Do the fixes on a text that is read as Vietnamese (any line with a mark, or a repaired word). */
export function fixVietnamese(text: string): string {
  const vi = /[ăâêôơưđĂÂÊÔƠƯĐàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/u.test(
    text,
  );
  if (!vi) return text;
  return text
    .split("\n")
    .map((line) => fixTones(fixCurrency(line).replace(/\p{L}+/gu, (w) => fixWord(w))))
    .join("\n");
}
