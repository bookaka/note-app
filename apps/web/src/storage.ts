/**
 * What the browser keeps: the session's secrets in localStorage (the refresh token; the access token
 * stays in memory) and the database image in IndexedDB.
 */
import type { SecureStorage } from "../../mobile/src/sync/secure-storage";

export function localSecureStorage(prefix = "note."): SecureStorage {
  return {
    get: (key) => Promise.resolve(localStorage.getItem(prefix + key)),
    set: (key, value) => {
      localStorage.setItem(prefix + key, value);
      return Promise.resolve();
    },
    remove: (key) => {
      localStorage.removeItem(prefix + key);
      return Promise.resolve();
    },
  };
}

const DB_NAME = "note-web";
const STORE = "files";
const KEY = "notes.sqlite";
const BLOBS = "blobs";

function openIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = () => {
      const names = req.result.objectStoreNames;
      if (!names.contains(STORE)) req.result.createObjectStore(STORE);
      if (!names.contains(BLOBS)) req.result.createObjectStore(BLOBS);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("indexedDB"));
  });
}

export async function loadImage(): Promise<Uint8Array | undefined> {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE).objectStore(STORE).get(KEY);
    req.onsuccess = () => resolve(req.result instanceof Uint8Array ? req.result : undefined);
    req.onerror = () => reject(req.error ?? new Error("indexedDB"));
  });
}

/** Which tab the image belongs to: written when a tab starts, checked with every save. */
const OWNER = "owner";
const me = crypto.randomUUID();

/** Makes this tab the one whose saves count, from now on. */
export async function claimImage(): Promise<void> {
  const db = await openIdb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(me, OWNER);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("indexedDB"));
    tx.onabort = () => reject(tx.error ?? new Error("indexedDB"));
  });
}

/**
 * Saves the database. False, with nothing written, when another tab has claimed it since: the check
 * and the write are one transaction, so a tab that was frozen cannot put its old copy over the new.
 */
export async function saveImage(image: Uint8Array): Promise<boolean> {
  const db = await openIdb();
  return new Promise<boolean>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    const files = tx.objectStore(STORE);
    let kept = false;
    const owner = files.get(OWNER);
    owner.onsuccess = () => {
      if (owner.result !== me) return;
      files.put(image, KEY);
      kept = true;
    };
    tx.oncomplete = () => resolve(kept);
    tx.onerror = () => reject(tx.error ?? new Error("indexedDB"));
    // a full disk ends the transaction without an error event of its own
    tx.onabort = () => reject(tx.error ?? new Error("indexedDB"));
  });
}

/** Attachment files (kept by key). */
export async function putBlob(key: string, blob: Blob): Promise<void> {
  const db = await openIdb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(BLOBS, "readwrite");
    tx.objectStore(BLOBS).put(blob, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("indexedDB"));
  });
}

export async function getBlob(key: string): Promise<Blob | undefined> {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(BLOBS).objectStore(BLOBS).get(key);
    req.onsuccess = () => resolve(req.result instanceof Blob ? req.result : undefined);
    req.onerror = () => reject(req.error ?? new Error("indexedDB"));
  });
}
