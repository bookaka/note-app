/**
 * The device side of attachments (P6): picking, shrinking and keeping files, reading an image for
 * the editor, opening a file with another app, the expo-file-system transfers, and removing files
 * no attachment row points at. Logic that can be tested without a phone lives in
 * src/sync/attachments.ts and src/store/attachments.ts.
 */
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import * as ImageManipulator from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import * as Sharing from "expo-sharing";
import { imageMimeOf } from "./image-mime";
import { MAX_FILE_BYTES, type AttachmentKind } from "./store/attachments";
import type { Transfer } from "./sync/attachments";

/** Longest side of an image kept for a note (A9). */
const IMAGE_MAX_SIDE = 2048;

const root = () => `${FileSystem.documentDirectory ?? ""}attachments/`;
export const attachmentCacheDir = () => `${FileSystem.cacheDirectory ?? ""}attachments/`;

async function ensureDir(dir: string): Promise<void> {
  const info = await FileSystem.getInfoAsync(dir);
  if (!info.exists) await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
}

export interface PickedFile {
  kind: AttachmentKind;
  name: string;
  size: number;
  localUri: string;
}

export class CameraDeniedError extends Error {
  constructor() {
    super("attachment: camera not allowed");
    this.name = "CameraDeniedError";
  }
}

export class FileTooLargeError extends Error {
  constructor() {
    super("attachment: file too large");
    this.name = "FileTooLargeError";
  }
}

/** Lets the user pick an image (or take one with the camera), shrinks it (longest side 2048, JPEG 0.8) and keeps it. Null if cancelled. */
export async function pickImage(
  id: string,
  source: "library" | "camera" = "library",
): Promise<PickedFile | null> {
  if (source === "camera" && !(await ImagePicker.requestCameraPermissionsAsync()).granted)
    throw new CameraDeniedError();
  const picked =
    source === "camera"
      ? await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 1 })
      : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 1 });
  const asset = picked.canceled ? undefined : picked.assets[0];
  if (!asset) return null;
  const longest = Math.max(asset.width, asset.height);
  const resize =
    longest > IMAGE_MAX_SIDE
      ? [
          {
            resize:
              asset.width >= asset.height ? { width: IMAGE_MAX_SIDE } : { height: IMAGE_MAX_SIDE },
          },
        ]
      : [];
  const shrunk = await ImageManipulator.manipulateAsync(asset.uri, resize, {
    compress: 0.8,
    format: ImageManipulator.SaveFormat.JPEG,
  });
  return keep(id, shrunk.uri, "image", `${asset.fileName?.replace(/\.[^.]*$/, "") ?? "image"}.jpg`);
}

/** Lets the user pick any file and keeps it; refuses one over 25 MB at once. Null if cancelled. */
export async function pickFile(id: string): Promise<PickedFile | null> {
  const picked = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true });
  const asset = picked.canceled ? undefined : picked.assets[0];
  if (!asset) return null;
  if ((asset.size ?? 0) > MAX_FILE_BYTES) throw new FileTooLargeError();
  return keep(id, asset.uri, "file", asset.name);
}

async function keep(
  id: string,
  from: string,
  kind: AttachmentKind,
  name: string,
): Promise<PickedFile> {
  await ensureDir(root());
  const to = `${root()}${id}`;
  await FileSystem.copyAsync({ from, to });
  const info = await FileSystem.getInfoAsync(to);
  const size = info.exists ? info.size : 0;
  if (size > MAX_FILE_BYTES) {
    await FileSystem.deleteAsync(to, { idempotent: true });
    throw new FileTooLargeError();
  }
  return { kind, name, size, localUri: to };
}

/** An image file as a data URI for the editor; "" when it is not a shown image type. */
export async function imageDataUri(localUri: string): Promise<string> {
  const base64 = await FileSystem.readAsStringAsync(localUri, {
    encoding: FileSystem.EncodingType.Base64,
  });
  const mime = imageMimeOf(base64);
  return mime ? `data:${mime};base64,${base64}` : "";
}

/** Opens a file with another app (the system share sheet). */
export async function openFile(localUri: string): Promise<void> {
  if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(localUri);
}

/** Uploads and downloads file to file with expo-file-system. */
export const expoTransfer: Transfer = {
  upload: async (url, fileUri, headers) => {
    const res = await FileSystem.uploadAsync(url, fileUri, {
      httpMethod: "PUT",
      uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
      headers: { ...headers, "Content-Type": "application/octet-stream" },
    });
    return { status: res.status, body: res.body };
  },
  download: async (url, toUri, headers) => {
    await ensureDir(attachmentCacheDir());
    const res = await FileSystem.downloadAsync(url, toUri, { headers });
    if (res.status !== 200) await FileSystem.deleteAsync(toUri, { idempotent: true });
    return { status: res.status };
  },
};

/** Deletes kept and cached files no attachment row points at (run at start). */
export async function removeUnreferencedFiles(referenced: Set<string>): Promise<number> {
  let removed = 0;
  for (const dir of [root(), attachmentCacheDir()]) {
    const info = await FileSystem.getInfoAsync(dir);
    if (!info.exists) continue;
    for (const name of await FileSystem.readDirectoryAsync(dir)) {
      const uri = `${dir}${name}`;
      if (!referenced.has(uri)) {
        await FileSystem.deleteAsync(uri, { idempotent: true });
        removed++;
      }
    }
  }
  return removed;
}
