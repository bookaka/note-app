/**
 * "New note" from outside the app (the icon's shortcut, notespike://new-note): makes a note and
 * opens it in this screen's place, so Back lands on the screen below.
 */
import { useEffect, useRef } from "react";
import { useNewNote } from "../src/new-note";

export default function NewNoteLink() {
  const make = useNewNote(true);
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return;
    done.current = true;
    make();
  }, [make]);
  return null;
}
