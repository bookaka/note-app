import { describe, expect, it } from "vitest";
import { imageMimeOf } from "./image-mime";

const b64 = (bytes: number[]) => Buffer.from(bytes).toString("base64");

describe("imageMimeOf", () => {
  it("knows the shown image types by their first bytes", () => {
    expect(imageMimeOf(b64([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toBe("image/jpeg");
    expect(imageMimeOf(b64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("image/png");
    expect(imageMimeOf(b64([...Buffer.from("GIF89a")]))).toBe("image/gif");
    expect(imageMimeOf(b64([...Buffer.from("RIFF"), 1, 2, 3, 4, ...Buffer.from("WEBPVP8 ")]))).toBe(
      "image/webp",
    );
  });

  it("refuses anything else (SVG, HTML, PDF)", () => {
    for (const s of ["<svg xmlns='x'/>", "<html>", "%PDF-1.7"]) {
      expect(imageMimeOf(Buffer.from(s).toString("base64")), s).toBeNull();
    }
  });
});
