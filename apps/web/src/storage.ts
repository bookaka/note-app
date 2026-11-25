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

function openIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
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
