/** A confirmation inside the page (instead of the browser's own dialog), answered with a promise. */
import { useEffect, useState } from "react";
import { useT } from "../../mobile/src/store/provider";
import { Sheet } from "./ui";

interface Ask {
  message: string;
  resolve: (ok: boolean) => void;
}

let show: ((a: Ask) => void) | null = null;

/** Asks the person to confirm; resolves true on "Continue", false on "Cancel" or Escape. */
export function ask(message: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (show) show({ message, resolve });
    else resolve(window.confirm(message));
  });
}

export function ConfirmHost() {
  const { t } = useT();
  const [current, setCurrent] = useState<Ask | null>(null);
  useEffect(() => {
    show = setCurrent;
    return () => {
      show = null;
    };
  }, []);
  if (!current) return null;
  const done = (ok: boolean) => {
    current.resolve(ok);
    setCurrent(null);
  };
  return (
    <Sheet title={t("continue")} onClose={() => done(false)}>
      <div className="form">
        <p style={{ whiteSpace: "pre-wrap" }}>{current.message}</p>
        <div className="actions">
          <span className="grow" />
          <button className="btn ghost" onClick={() => done(false)}>
            {t("cancel")}
          </button>
          <button className="btn" autoFocus onClick={() => done(true)}>
            {t("continue")}
          </button>
        </div>
      </div>
    </Sheet>
  );
}
