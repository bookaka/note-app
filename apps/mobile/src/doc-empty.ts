/** Whether a note's text is empty, kept up to date as the note changes. */
import { useEffect, useState } from "react";
import type * as Y from "yjs";
import { plainText } from "./note-text";

export function useDocEmpty(doc: Y.Doc): boolean {
  const [empty, setEmpty] = useState(() => plainText(doc).trim() === "");
  useEffect(() => {
    const check = () => setEmpty(plainText(doc).trim() === "");
    check();
    doc.on("update", check);
    return () => doc.off("update", check);
  }, [doc]);
  return empty;
}
