/**
 * Where the session's secrets live: the refresh token and the user id, in the platform's keystore
 * (expo-secure-store: Android Keystore, iOS Keychain). The access token never comes here; it stays
 * in memory. MemoryStorage is the stand-in for tests.
 */
export interface SecureStorage {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export class MemoryStorage implements SecureStorage {
  private readonly values = new Map<string, string>();

  get(key: string): Promise<string | null> {
    return Promise.resolve(this.values.get(key) ?? null);
  }

  set(key: string, value: string): Promise<void> {
    this.values.set(key, value);
    return Promise.resolve();
  }

  remove(key: string): Promise<void> {
    this.values.delete(key);
    return Promise.resolve();
  }
}

/** The app's storage. Loaded lazily so tests in Node never import the native module. */
export function expoSecureStorage(): SecureStorage {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const store = require("expo-secure-store") as typeof import("expo-secure-store");
  return {
    get: (key) => store.getItemAsync(key),
    // readable while the phone is locked (after its first unlock): iOS may start the app then, for a
    // push or a place, and a session it could not read would look signed out
    set: (key, value) =>
      store.setItemAsync(key, value, { keychainAccessible: store.AFTER_FIRST_UNLOCK }),
    remove: (key) => store.deleteItemAsync(key),
  };
}
