/**
 * The browser side of attachments: picking and shrinking files, keeping them (in IndexedDB, under a
 * key that stands where the app has a file path), showing an image in the editor, opening a file,
 * and the uploads and downloads that AttachmentSync asks for.
 */
import { MAX_FILE_BYTES, type AttachmentKind } from "../../mobile/src/store/attachments";
import type { Transfer } from "../../mobile/src/sync/attachments";
import { getBlob, putBlob } from "./storage";

/** Longest side of an image kept for a note. */
const IMAGE_MAX_SIDE = 2048;

export class FileTooLargeError extends Error {
  constructor() {
    super("attachment: file too large");
    this.name = "FileTooLargeError";
  }
}

export interface PickedFile {
  kind: AttachmentKind;
  name: string;
  size: number;
  localUri: string;
}

/** The key under which a note's own file is kept. */
export const keptKey = (id: string) => `kept:${id}`;
/** Where downloaded attachments are kept (AttachmentSync adds the note and attachment ids). */
export const CACHE_DIR = "cache:";

async function shrink(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const longest = Math.max(bitmap.width, bitmap.height);
  const scale = longest > IMAGE_MAX_SIDE ? IMAGE_MAX_SIDE / longest : 1;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("image"))), "image/jpeg", 0.8),
  );
}

/** Shrinks an image (longest side 2048, JPEG 0.8) and keeps it. */
export async function keepImage(id: string, file: File): Promise<PickedFile> {
  const blob = await shrink(file);
  if (blob.size > MAX_FILE_BYTES) throw new FileTooLargeError();
  await putBlob(keptKey(id), blob);
  return {
    kind: "image",
    name: `${file.name.replace(/\.[^.]*$/, "") || "image"}.jpg`,
    size: blob.size,
    localUri: keptKey(id),
  };
}

/** Keeps any file; one over 25 MB is refused at once. */
export async function keepFile(id: string, file: File): Promise<PickedFile> {
  if (file.size > MAX_FILE_BYTES) throw new FileTooLargeError();
  await putBlob(keptKey(id), file);
  return { kind: "file", name: file.name, size: file.size, localUri: keptKey(id) };
}

const SHOWN = /^image\/(png|jpeg|gif|webp)$/;

/** An image as a data URI for the editor; "" when it is not a shown image type. */
export async function imageDataUri(key: string): Promise<string> {
  const blob = await getBlob(key);
  if (!blob || !SHOWN.test(blob.type)) return "";
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error ?? new Error("read"));
    r.readAsDataURL(blob);
  });
}

/** Saves a kept file to the person's computer. */
export async function openFile(key: string, name: string): Promise<void> {
  const blob = await getBlob(key);
  if (!blob) throw new Error("missing file");
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name || "file";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export const webTransfer: Transfer = {
  upload: async (url, fileUri, headers) => {
    const blob = await getBlob(fileUri);
    if (!blob) return { status: 404, body: "" };
    const res = await fetch(url, {
      method: "PUT",
      headers: { ...headers, "Content-Type": "application/octet-stream" },
      body: blob,
    });
    return { status: res.status, body: await res.text() };
  },
  download: async (url, toUri, headers) => {
    const res = await fetch(url, { headers });
    if (res.status === 200) await putBlob(toUri, await res.blob());
    return { status: res.status };
  },
};
