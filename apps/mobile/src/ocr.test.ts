import { describe, expect, it } from "vitest";
import { runOcr, type TextRecognizer } from "./ocr";
import { LocalStore } from "./store";
import { openNodeDb } from "./store/node-db";

function withImage(name = "anh.jpg") {
  const store = new LocalStore(openNodeDb());
  const note = store.createNote({ title: "Chi phí" });
  store.addAttachment({
    id: "img1",
    noteId: note.id,
    kind: "image",
    name,
    size: 10,
    localUri: "file:///a.jpg",
  });
  return { store, note };
}

describe("text in images (P12)", () => {
  it("makes an image findable by the words in it, once", async () => {
    const { store, note } = withImage();
    const seen: string[] = [];
    const recognizer: TextRecognizer = {
      recognize: (uri) => {
        seen.push(uri);
        return Promise.resolve("HÓA ĐƠN\nTổng cộng 150.000đ");
      },
    };
    expect(store.search("tong cong")).toEqual([]);
    expect(await runOcr(store, recognizer)).toBe(1);
    expect(store.search("tong cong").map((h) => h.note.id)).toEqual([note.id]);
    expect(store.search("hoa don").map((h) => h.note.id)).toEqual([note.id]);
    expect(await runOcr(store, recognizer)).toBe(0);
    expect(seen).toEqual(["file:///a.jpg"]);
  });

  it("keeps a locked note's image text out of search, and skips unreadable images", async () => {
    const { store, note } = withImage();
    await runOcr(store, { recognize: () => Promise.resolve("mật khẩu wifi") });
    store.setLocked(note.id, true);
    expect(store.search("wifi")).toEqual([]);
    const other = withImage();
    expect(await runOcr(other.store, { recognize: () => Promise.reject(new Error("bad")) })).toBe(
      1,
    );
    expect(other.store.pendingOcr(10)).toEqual([]);
    expect(await runOcr(other.store, null)).toBe(0);
  });
});
