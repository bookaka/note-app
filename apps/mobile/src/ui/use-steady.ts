/**
 * A value that waits a moment before taking a passing state: while `passing(next)` is true the
 * previous value stays for `delayMs`, and the passing state shows only if it is still there then.
 * Every other change shows at once. Status lines use it so a quick "sending" does not blink.
 */
import { useEffect, useState } from "react";

export function useSteady<T>(next: T, passing: (v: T) => boolean, delayMs: number): T {
  const [shown, setShown] = useState(next);
  const wait = passing(next);
  useEffect(() => {
    if (!wait) {
      setShown(next);
      return;
    }
    const timer = setTimeout(() => setShown(next), delayMs);
    return () => clearTimeout(timer);
  }, [next, wait, delayMs]);
  return wait ? shown : next;
}
