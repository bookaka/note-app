/** A small message that slides up from the bottom, with an optional Undo. */
import { useEffect, useState } from "react";

interface Toast {
  id: number;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}

let next = 1;
const listeners = new Set<(t: Toast) => void>();

export function showToast(message: string, action?: { label: string; run: () => void }): void {
  const toast: Toast = { id: next++, message, actionLabel: action?.label, onAction: action?.run };
  for (const l of listeners) l(toast);
}

export function Toasts() {
  const [toast, setToast] = useState<Toast | null>(null);
  useEffect(() => {
    const on = (t: Toast) => setToast(t);
    listeners.add(on);
    return () => void listeners.delete(on);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toast.onAction ? 5000 : 2600);
    return () => clearTimeout(timer);
  }, [toast]);
  if (!toast) return null;
  return (
    <div className="toast" key={toast.id} role="status" aria-live="polite">
      <span>{toast.message}</span>
      {toast.onAction && (
        <button
          onClick={() => {
            toast.onAction?.();
            setToast(null);
          }}
        >
          {toast.actionLabel}
        </button>
      )}
    </div>
  );
}
