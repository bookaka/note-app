/**
 * The meaning-based answer for the text in a search field, for any screen that has an API client and
 * knows whether the person is signed in (the phone and the web version each have their own session).
 * It asks the server a moment after typing stops. Quiet by design: signed out, offline or a server
 * without the service just means there is nothing to add to the results on this device.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, type ApiClient } from "./api";
import { ASK_DELAY_MS, RecallClient, worthAsking, type RecallResult } from "./recall";

export function useRecallWith(
  api: ApiClient,
  signedIn: boolean,
  question: string,
): { result: RecallResult | null; loading: boolean } {
  const client = useMemo(() => new RecallClient(api), [api]);
  const [result, setResult] = useState<RecallResult | null>(null);
  const [loading, setLoading] = useState(false);
  const missing = useRef(false); // the server answered 404: it has no such service, stop asking
  const latest = useRef(0);

  useEffect(() => {
    const q = question.trim();
    const mine = ++latest.current;
    if (!signedIn || missing.current || !worthAsking(q)) {
      setResult(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    const timer = setTimeout(() => {
      client
        .ask(q)
        .then((r) => {
          if (latest.current === mine) setResult(r);
        })
        .catch((e: unknown) => {
          if (e instanceof ApiError && e.status === 404) missing.current = true;
          if (latest.current === mine) setResult(null);
        })
        .finally(() => {
          if (latest.current === mine) setLoading(false);
        });
    }, ASK_DELAY_MS);
    return () => clearTimeout(timer);
  }, [question, signedIn, client]);

  return { result, loading };
}
