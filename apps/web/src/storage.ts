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

export async function saveImage(image: Uint8Array): Promise<void> {
  const db = await openIdb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(image, KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("indexedDB"));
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
