/** Small shared pieces of the web UI: icons, modal sheet, hash navigation helpers. */
import { createPortal } from "react-dom";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useT } from "../../mobile/src/store/provider";

const PATHS: Record<string, string> = {
  check: "M5 12.5l4.5 4.5L19 7.5",
  plus: "M12 5v14M5 12h14",
  x: "M6 6l12 12M18 6L6 18",
  calendar:
    "M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v11a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.5zM4 10h16M8 2.5v3M16 2.5v3",
  task: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8 12.5l3 3 5-6",
  note: "M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h6",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4",
  settings:
    "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.3.9a7 7 0 0 0-2-1.2L14.2 3h-4l-.4 2.6a7 7 0 0 0-2 1.2l-2.3-.9-2 3.4 2 1.5a7 7 0 0 0 0 2.4l-2 1.5 2 3.4 2.3-.9a7 7 0 0 0 2 1.2l.4 2.6h4l.4-2.6a7 7 0 0 0 2-1.2l2.3.9 2-3.4-2-1.5c.1-.4.1-.8.1-1.2z",
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6",
  chevron: "M9 5l7 7-7 7",
  chevronLeft: "M15 5l-7 7 7 7",
  chevronDown: "M5 9l7 7 7-7",
  chevronUp: "M5 15l7-7 7 7",
  bookmark: "M7 4h10v17l-5-4-5 4z",
  clock: "M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM12 8.5V13l3 2",
  flag: "M5 21V4h12l-2 5 2 5H5",
  repeat: "M17 2l3 3-3 3M4 11V9a4 4 0 0 1 4-4h12M7 22l-3-3 3-3M20 13v2a4 4 0 0 1-4 4H4",
  layers: "M12 3l9 5-9 5-9-5zM3 13l9 5 9-5",
  more: "M6 12h.01M12 12h.01M18 12h.01",
  download: "M12 4v12M7 11l5 5 5-5M5 20h14",
  logout: "M10 4H5v16h5M15 8l4 4-4 4M19 12H9",
  sun: "M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
  moon: "M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z",
  link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1",
  cloud: "M7 18a4.5 4.5 0 0 1-.5-9A6 6 0 0 1 18 8.5 4 4 0 0 1 17.5 18z",
  cloudOff: "M7 18a4.5 4.5 0 0 1-.5-9A6 6 0 0 1 18 8.5 4 4 0 0 1 17.5 18zM4 4l16 16",
  users:
    "M16 20v-1a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v1M9.5 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM21 20v-1a4 4 0 0 0-3-3.9M16 4.2a3.5 3.5 0 0 1 0 6.6",
  mic: "M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zM6 11a6 6 0 0 0 12 0M12 17v4",
  spark:
    "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 17l.8 2.2L22 20l-2.2.8L19 23l-.8-2.2L16 20l2.2-.8z",
  globe:
    "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18",
  hash: "M5 9h14M5 15h14M10 4L8 20M16 4l-2 16",
  pin: "M9 4h6l-1 6 3 3H7l3-3zM12 13v8",
  copy: "M9 9h10v11H9zM5 15V4h10",
  droplet: "M12 3s6 6.2 6 10.5A6 6 0 0 1 6 13.5C6 9.2 12 3 12 3z",
  printer: "M7 8V3h10v5M7 17H4v-7h16v7h-3M7 14h10v7H7z",
  book: "M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM4 19a2 2 0 0 1 2-2h13",
  arrowUp: "M12 19V5M6 11l6-6 6 6",
  arrowDown: "M12 5v14M6 13l6 6 6-6",
  image: "M4 5h16v14H4zM8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM4 17l5-5 4 4 3-3 4 4",
  paperclip: "M20 11l-8.5 8.5a5 5 0 0 1-7-7L13 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L14 7",
  message: "M4 5h16v11H9l-5 4z",
  upload: "M12 20V8M7 13l5-5 5 5M5 4h14",
};

export function Icon({ name, size = 20 }: { name: keyof typeof PATHS | string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name] ?? ""} />
    </svg>
  );
}

/** Enter, unless it only picks a word in an input method (Vietnamese, Chinese, Japanese typing). */
export const isEnter = (e: { key: string; nativeEvent: Event }) =>
  e.key === "Enter" && !(e.nativeEvent as globalThis.KeyboardEvent).isComposing;

/** The open dialogs, the one on top last. */
const dialogs: { box: HTMLElement | null; opener: HTMLElement | null }[] = [];
export const dialogOpen = () => dialogs.length > 0;

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="file"]), select:not([disabled]), textarea:not([disabled]), iframe, [tabindex="0"]';

/**
 * What every dialog does with the keyboard: the focus goes into it and stays there (Tab goes round),
 * Escape closes the one on top, and the control that opened it gets the focus back.
 */
export function useDialog(box: RefObject<HTMLElement | null>, onClose: () => void): void {
  // read while drawing: by the time effects run, a field with autoFocus already has the focus
  const [opener] = useState(() => {
    const active = document.activeElement as HTMLElement | null;
    // opened by a row of a menu that closes with the click: back to what opened the menu
    return { active, before: dialogs.find((d) => d.box?.contains(active))?.opener ?? null };
  });
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  // (a layout effect, so one dialog gives the focus back before the next one's field takes it)
  useLayoutEffect(() => {
    const me = { box: box.current, opener: opener.active };
    dialogs.push(me);
    if (!box.current?.contains(document.activeElement)) box.current?.focus();
    const on = (e: KeyboardEvent) => {
      if (dialogs[dialogs.length - 1] !== me) return;
      if (e.key === "Escape") {
        close.current();
        return;
      }
      if (e.key !== "Tab" || !box.current) return;
      const items = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        (x) => x.offsetParent !== null,
      );
      const first = items[0];
      const last = items[items.length - 1];
      const at = document.activeElement;
      const outside = !box.current.contains(at) || at === box.current;
      if (e.shiftKey ? outside || at === first : outside || at === last) {
        e.preventDefault();
        (e.shiftKey ? last : first)?.focus();
      }
    };
    window.addEventListener("keydown", on);
    return () => {
      window.removeEventListener("keydown", on);
      dialogs.splice(dialogs.indexOf(me), 1);
      (opener.active?.isConnected ? opener.active : opener.before)?.focus();
    };
  }, []);
}

/**
 * A dialog over a dimmed page: Escape or a click outside closes it. On a touch screen it is a
 * bottom sheet that is dragged down by its title bar to close, like the app's.
 */
export function Sheet({
  title,
  onClose,
  children,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const { t } = useT();
  const modal = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  useDialog(sheet, onClose);
  const drag = useRef<{ y0: number; t0: number; dy: number } | null>(null);
  const closing = useRef<ReturnType<typeof setTimeout> | null>(null);
  // a close that was started by a flick must not run after the sheet is gone another way
  useEffect(() => () => void (closing.current && clearTimeout(closing.current)), []);
  const settle = (dy: number, close: boolean) => {
    const el = sheet.current;
    if (!el) return;
    el.style.transition = "transform 0.18s ease-out";
    el.style.transform = close ? "translateY(105vh)" : "translateY(0)";
    if (modal.current) modal.current.style.opacity = close ? "0" : "1";
    if (close) closing.current = setTimeout(onClose, 170);
    void dy;
  };
  const grab = {
    onPointerDown: (e: PointerEvent<HTMLDivElement>) => {
      if (e.pointerType === "mouse") return; // a mouse has the close button and Escape
      // a finger on the close button is a tap, not the start of a drag (capturing the pointer would
      // send the click to the title bar instead of the button)
      if ((e.target as HTMLElement).closest("button")) return;
      drag.current = { y0: e.clientY, t0: performance.now(), dy: 0 };
      try {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      } catch {
        // a pointer that cannot be captured still reaches this element
      }
    },
    onPointerMove: (e: PointerEvent<HTMLDivElement>) => {
      const d = drag.current;
      if (!d || !sheet.current) return;
      d.dy = Math.max(0, e.clientY - d.y0);
      sheet.current.style.animation = "none"; // the entrance animation would hold the transform
      sheet.current.style.transition = "none";
      sheet.current.style.transform = `translateY(${d.dy}px)`;
      if (modal.current) {
        modal.current.style.opacity = String(1 - Math.min(d.dy / (window.innerHeight * 0.7), 0.8));
      }
    },
    onPointerUp: () => {
      const d = drag.current;
      drag.current = null;
      if (!d) return;
      const speed = d.dy / Math.max(1, performance.now() - d.t0);
      settle(d.dy, d.dy > 90 || (d.dy > 30 && speed > 0.8));
    },
    onPointerCancel: () => {
      const d = drag.current;
      drag.current = null;
      if (d) settle(d.dy, false);
    },
  };
  // in the body, not in the page: the page's own animation would make a fixed overlay relative to it
  return createPortal(
    <div
      ref={modal}
      className="modal"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={sheet}
        tabIndex={-1}
        className={`sheet${wide ? " wide" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="sheet-head" {...grab}>
          <h3>{title}</h3>
          <button className="icon-btn" aria-label={t("close")} onClick={onClose}>
            <Icon name="x" />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function go(hash: string): void {
  location.hash = hash;
}

/** Downloads text as a file. */
export function download(name: string, content: string | Blob, type = "text/markdown"): void {
  const url = URL.createObjectURL(
    typeof content === "string" ? new Blob([content], { type: `${type};charset=utf-8` }) : content,
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Asks for one line of text (a folder name, tags). */
export function NameSheet({
  title,
  initial = "",
  placeholder,
  submitLabel,
  cancelLabel,
  allowEmpty = false,
  onSubmit,
  onClose,
}: {
  title: string;
  initial?: string;
  placeholder?: string;
  submitLabel: string;
  cancelLabel: string;
  /** Saving nothing is an answer too (all the tags taken off). */
  allowEmpty?: boolean;
  onSubmit: (value: string) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initial);
  const missing = !allowEmpty && value.trim() === "";
  const submit = () => {
    if (missing) return;
    onSubmit(value.trim());
    onClose();
  };
  return (
    <Sheet title={title} onClose={onClose}>
      <div className="form">
        <input
          className="field"
          autoFocus
          value={value}
          placeholder={placeholder}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => isEnter(e) && submit()}
        />
        <div className="actions">
          <span className="grow" />
          <button className="btn ghost" onClick={onClose}>
            {cancelLabel}
          </button>
          <button className="btn" onClick={submit} disabled={missing}>
            {submitLabel}
          </button>
        </div>
      </div>
    </Sheet>
  );
}
