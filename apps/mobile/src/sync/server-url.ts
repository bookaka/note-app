/** Which server the app talks to. */

/** The PC as the Android emulator sees it. */
export const DEV_DEFAULT_SERVER = "http://10.0.2.2:8080";

/**
 * Release builds always use the address built into the app. Development builds use the address
 * set in Settings, else the PC from the emulator (the built-in address is the production one,
 * which a development build should not reach by default).
 */
export function chooseServerUrl(
  dev: boolean,
  setting: string | null,
  builtIn: string | undefined,
): string {
  if (dev) return setting || DEV_DEFAULT_SERVER;
  return builtIn ?? "";
}
