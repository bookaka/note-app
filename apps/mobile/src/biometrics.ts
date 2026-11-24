/**
 * The phone's own lock (P11): Face ID, Touch ID, fingerprint or, as the system allows, the device
 * passcode. A locked note is a lock on this phone only: the note is not encrypted and still syncs.
 */
import * as LocalAuthentication from "expo-local-authentication";

/** True when this phone has a lock the app can ask for (enrolled biometrics or a passcode). */
export async function canLock(): Promise<boolean> {
  const level = await LocalAuthentication.getEnrolledLevelAsync();
  return level !== LocalAuthentication.SecurityLevel.NONE;
}

/** Asks the phone to confirm it is the owner; true when it did. */
export async function confirmOwner(prompt: string, cancelLabel: string): Promise<boolean> {
  const r = await LocalAuthentication.authenticateAsync({
    promptMessage: prompt,
    cancelLabel,
    disableDeviceFallback: false,
  });
  return r.success;
}
