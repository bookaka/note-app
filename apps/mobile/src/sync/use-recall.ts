import { useSession } from "./provider";
import { useRecallWith } from "./recall-hook";
import type { RecallResult } from "./recall";

/** The meaning-based answer for the text in the search field (see recall-hook.ts). */
export function useRecall(question: string): { result: RecallResult | null; loading: boolean } {
  const { api, state } = useSession();
  return useRecallWith(api, state === "signed_in", question);
}
