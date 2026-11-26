import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { crc32, readZip, text, utf8, writeZip } from "./zip";

describe("zip", () => {
  it("knows the CRC-32 of a known string", () => {
    expect(crc32(utf8("123456789"))).toBe(0xcbf43926);
  });

  it("writes entries that read back, with Vietnamese names and text", async () => {
    const zip = writeZip([
      { name: "Học tập/Ghi chú đầu.md", data: utf8("# Tiêu đề\n\nNội dung 😀") },
      { name: "data.json", data: utf8('{"a":1}') },
    ]);
    const back = await readZip(
      zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength) as ArrayBuffer,
    );
    expect(back.map((e) => e.name)).toEqual(["Học tập/Ghi chú đầu.md", "data.json"]);
    expect(text(back[0]!.data)).toBe("# Tiêu đề\n\nNội dung 😀");
  });

  it("reads a deflated entry made by another program", async () => {
    const raw = new Uint8Array(deflateRawSync(Buffer.from("hello hello hello")));
    const name = utf8("a.txt");
    const body = utf8("hello hello hello");
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(8, 8, true);
    lv.setUint32(14, crc32(body), true);
    lv.setUint32(18, raw.length, true);
    lv.setUint32(22, body.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const cd = new Uint8Array(46 + name.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(10, 8, true);
    cv.setUint32(16, crc32(body), true);
    cv.setUint32(20, raw.length, true);
    cv.setUint32(24, body.length, true);
    cv.setUint16(28, name.length, true);
    cd.set(name, 46);
    const end = new Uint8Array(22);
    const ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, 1, true);
    ev.setUint16(10, 1, true);
    ev.setUint32(12, cd.length, true);
    ev.setUint32(16, local.length + raw.length, true);
    const all = new Uint8Array(local.length + raw.length + cd.length + end.length);
    all.set(local, 0);
    all.set(raw, local.length);
    all.set(cd, local.length + raw.length);
    all.set(end, local.length + raw.length + cd.length);
    const back = await readZip(all.buffer);
    expect(text(back[0]!.data)).toBe("hello hello hello");
  });
});
