/**
 * Two things can sync in one run of the app's code: the app itself (SyncProvider) and a push that woke
 * the app without a screen. They must not run side by side, because each would trade the same refresh
 * token and the server ends a session whose token is used twice. So a push uses the app's own sync when
 * there is one, and the app waits for a push that is already syncing before it opens the session.
 */
let app: (() => Promise<void>) | null = null;
let headless: Promise<void> | null = null;

/** The app syncs from now on; returns the function that takes it back. */
export function appSyncs(syncNow: () => Promise<void>): () => void {
  app = syncNow;
  return () => {
    if (app === syncNow) app = null;
  };
}

/** Resolves when no push is syncing any more. */
export async function headlessDone(): Promise<void> {
  await headless?.catch(() => undefined);
}

/** One sync pass: the app's when it runs, or else `alone` (at most one at a time). */
export function syncOnce(alone: () => Promise<void>): Promise<void> {
  if (app) return app();
  headless ??= alone().finally(() => {
    headless = null;
  });
  return headless;
}
