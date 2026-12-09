#!/usr/bin/env node
// A stand-in for the Gemini API, for trying the notes chat end to end without a key (and for the web
// end-to-end run). It answers from the passages it is given: one point that quotes the first words of
// the first passage. Two question words steer it, to try the server's checks:
//   "bịa" - it also invents a point (quoting words that are not in any note); the server must drop it
//   "zzz" - it says it found nothing
// The `extra` text is returned only when the request allows it (as the real prompt would make it).
//
// Standalone: `node scripts/fake-gemini.mjs [port]`, then run the API with
//   AI_PROVIDER=gemini GEMINI_API_KEY=anything GEMINI_BASE_URL=http://127.0.0.1:<port>
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

/**
 * @param {string} last the last user message: the passages, then "Question: ..."
 * @param {string} system the system prompt
 */
function answer(last, system) {
  const m = /<passage n="(\d+)">\nNote: (.*)\n([\s\S]*?)\n<\/passage>/.exec(last);
  /** @type {{ text: string, quote: string, sources: number[] }[]} */
  const points = [];
  if (m && !/zzz/.test(last)) {
    const line =
      (m[3] ?? "")
        .split("\n")
        .map((l) => l.trim())
        .find((l) => l && !/^(Section:|Checklist)/.test(l)) ?? "";
    const quote = line
      .replace(/^[-*]\s*(\[[ xX]\]\s*)?/, "")
      .split(/\s+/)
      .slice(0, 6)
      .join(" ");
    if (quote.length > 3) {
      points.push({
        text: `Ghi chú "${m[2]}" nói: ${line.replace(/^[-*]\s*/, "")}`,
        quote,
        sources: [Number(m[1])],
      });
    }
  }
  if (/bịa/.test(last)) {
    points.push({
      text: "Bác sĩ tên là Lan và hẹn lúc 9 giờ.",
      quote: "bác sĩ tên là Lan",
      sources: [1],
    });
  }
  return {
    found: points.length > 0,
    points,
    extra: /may hold a short addition/.test(system)
      ? "Gợi ý thêm (AI giả lập, không có trong ghi chú): nên kiểm tra lại định kỳ."
      : "",
  };
}

/**
 * @param {number} [port] 0 picks a free one
 * @returns {Promise<{ url: string, close: () => Promise<void> }>}
 */
export function startFakeGemini(port = 0) {
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      const last = body.contents?.at(-1)?.parts?.[0]?.text ?? "";
      const system = body.systemInstruction?.parts?.[0]?.text ?? "";
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          candidates: [
            {
              content: { parts: [{ text: JSON.stringify(answer(last, system)) }] },
              finishReason: "STOP",
            },
          ],
          usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 60 },
        }),
      );
    });
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      const addr = /** @type {import("node:net").AddressInfo} */ (server.address());
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((done) => server.close(() => done(undefined))),
      });
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { url } = await startFakeGemini(Number(process.argv[2] ?? 9099));
  console.log(`fake gemini on ${url}`);
}
