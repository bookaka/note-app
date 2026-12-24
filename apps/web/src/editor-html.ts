/**
 * The editor page, the same bundle the app's web view shows (built by scripts/build-editor.mjs). It is
 * almost half of the web app's code and only a note needs it, so it is a file of its own (editor.js),
 * fetched once the app is on the screen.
 */
import { useEffect, useState } from "react";

let html: string | undefined;
let loading: Promise<string> | undefined;

export function loadEditorHtml(): Promise<string> {
  loading ??= import("../../mobile/src/editor-html.generated").then(
    (m) => (html = m.EDITOR_HTML),
    (error: unknown) => {
      loading = undefined; // the next call tries again
      throw error;
    },
  );
  return loading;
}

const RETRY_MS = 2000;

/** The editor page, or undefined until it is here (tried again while the network is away). */
export function useEditorHtml(): string | undefined {
  const [value, setValue] = useState(html);
  useEffect(() => {
    if (value !== undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let open = true;
    const load = () =>
      loadEditorHtml().then(
        (page) => open && setValue(page),
        () => {
          if (open) timer = setTimeout(() => void load(), RETRY_MS);
        },
      );
    void load();
    return () => {
      open = false;
      clearTimeout(timer);
    };
  }, [value]);
  return value;
}
