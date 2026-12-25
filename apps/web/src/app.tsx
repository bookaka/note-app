/** The web app: the public page and sign-in for visitors, and the app (tabs) once signed in. */
import { useEffect, useState } from "react";
import { useStore, useStoreQuery, useT } from "../../mobile/src/store/provider";
import { CalendarPage } from "./calendar";
import { ChecklistPage, openNewTask } from "./checklist";
import { ChoosePasswordPage, RequestLinkPage } from "./email-link";
import { Landing, Login } from "./landing";
import { loadEditorHtml } from "./editor-html";
import { NotePage } from "./note";
import { NotesPage } from "./notes";
import { PlanPage } from "./plan";
import { PlanWeekPage } from "./plan-week";
import { ReviewPage } from "./review";
import { ChatPage } from "./chat";
import { SearchPage } from "./search";
import { SettingsPage, TrashPage } from "./settings";
import { TeamPage, TeamsPage } from "./teams";
import { useSession, useSyncStatus } from "./sync";
import { watchOcr } from "./ocr-web";
import { useReminders } from "./notify";
import { ConfirmHost } from "./confirm";
import { FocusPage } from "./focus";
import { Palette } from "./palette";
import { PublicNotePage } from "./public-note";
import { ShortcutsSheet } from "./shortcuts";
import { takeGoogleReturn } from "./google-web";
import { showToast } from "./toast";
import { bannerOf, PENDING_SHOWN_AFTER_MS } from "../../mobile/src/sync/banner";
import { statusKey } from "../../mobile/src/sync/status-text";
import { Toasts } from "./toast";
import { useFocusAlarm } from "./focus-timer";
import { openNewNote } from "./new-note";
import { TaskSheet } from "./task-sheet";
import type { Task } from "../../mobile/src/tasks/model";
import { Icon, dialogOpen, go } from "./ui";

declare const __PREVIEW__: boolean;

/** A part of the address, decoded; one that was cut or typed wrong ("%") is taken as it is. */
function decodePart(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

function useRoute(): string[] {
  const read = () => location.hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodePart);
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => setRoute(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

/** The chosen appearance (light, dark, or the browser's) reaches the page's CSS. */
function useTheme(): void {
  const theme = useStoreQuery((s) => s.getSetting("theme")) ?? "system";
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "light" || theme === "dark") root.dataset.theme = theme;
    else delete root.dataset.theme;
  }, [theme]);
}

const TABS = [
  { key: "", icon: "task", label: "tabChecklist" },
  { key: "calendar", icon: "calendar", label: "tabCalendar" },
  { key: "notes", icon: "note", label: "tabNotes" },
  { key: "focus", icon: "clock", label: "webFocusTitle" },
  { key: "search", icon: "search", label: "tabSearch" },
  { key: "ask", icon: "spark", label: "askAi" },
] as const;

/** Keyboard shortcuts: N new note, T new task, / search, G then C, K or N to go somewhere. */
function useShortcuts(openPalette: () => void, openHelp: () => void): void {
  const store = useStore();
  useEffect(() => {
    let goPending = 0;
    const on = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      // a dialog is open: its own keys work, the app's behind it wait
      if (dialogOpen()) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        openPalette();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      if (
        el &&
        (el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          el.tagName === "SELECT" ||
          el.isContentEditable)
      )
        return;
      if (e.key === "?") {
        e.preventDefault();
        openHelp();
        return;
      }
      const k = e.key.toLowerCase();
      if (goPending > Date.now()) {
        goPending = 0;
        if (k === "c") location.hash = "#/";
        else if (k === "k") location.hash = "#/calendar";
        else if (k === "n") location.hash = "#/notes";
        else if (k === "s") location.hash = "#/search";
        else return;
        e.preventDefault();
        return;
      }
      if (k === "g") goPending = Date.now() + 1200;
      else if (k === "/") {
        e.preventDefault();
        location.hash = "#/search";
      } else if (k === "t") {
        e.preventDefault();
        location.hash = "#/";
        setTimeout(openNewTask, 80);
      } else if (k === "n") {
        e.preventDefault();
        openNewNote(store);
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [store, openPalette]);
}

const TITLES: Record<
  string,
  | "tabChecklist"
  | "tabCalendar"
  | "tabNotes"
  | "tabSearch"
  | "askAi"
  | "settings"
  | "trash"
  | "teams"
  | "webFocusTitle"
  | "planTitle"
  | "planWeek"
  | "reviewTitle"
> = {
  "": "tabChecklist",
  calendar: "tabCalendar",
  focus: "webFocusTitle",
  plan: "planTitle",
  "plan-week": "planWeek",
  review: "reviewTitle",
  notes: "tabNotes",
  note: "tabNotes",
  tag: "tabNotes",
  search: "tabSearch",
  ask: "askAi",
  settings: "settings",
  trash: "trash",
  teams: "teams",
  team: "teams",
};

/** The tab's title says where you are. */
function useDocumentTitle(route: string[]): void {
  const { t } = useT();
  const key = TITLES[route[0] ?? ""];
  useEffect(() => {
    document.title = key ? `${t(key)} · calmnote` : "calmnote";
  }, [key, t]);
}

function Shell({ route }: { route: string[] }) {
  const { t } = useT();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  useShortcuts(
    () => setPaletteOpen(true),
    () => setHelpOpen(true),
  );
  useReminders();
  useFocusAlarm(route[0] !== "focus");
  const [task, setTask] = useState<Task | null>(null);
  const store = useStore();
  useEffect(() => watchOcr(store), [store]);
  // fetched ahead, so the first note opens at once (and without a network)
  useEffect(() => void loadEditorHtml().catch(() => undefined), []);
  const { email, syncNow } = useSession();
  const status = useSyncStatus();
  const [pendingLong, setPendingLong] = useState(false);
  useEffect(() => {
    if (status.waiting === 0) {
      setPendingLong(false);
      return;
    }
    const id = setTimeout(() => setPendingLong(true), PENDING_SHOWN_AFTER_MS);
    return () => clearTimeout(id);
  }, [status.waiting > 0]);
  const banner = bannerOf(status, pendingLong && status.waiting > 0);
  const page = route[0] ?? "";
  const active =
    page === "note" || page === "tag"
      ? "notes"
      : page === "trash" || page === "teams" || page === "team"
        ? "settings"
        : page;
  return (
    <div className="shell">
      <nav className="nav" aria-label="Main">
        <a className="brand" href="#/">
          <img className="logo" src="icon.svg" alt="" width={32} height={32} /> calmnote
        </a>
        {TABS.map((tab) => (
          <a
            key={tab.key}
            href={`#/${tab.key}`}
            className={`${active === tab.key ? "on" : ""}${tab.key === "search" ? " phone-only" : ""}${tab.key === "ask" ? " wide-only" : ""}`}
            aria-current={active === tab.key ? "page" : undefined}
          >
            <Icon name={tab.icon} size={20} /> <span>{t(tab.label)}</span>
          </a>
        ))}
        <div className="grow" />
        <button className="nav-search" onClick={() => setPaletteOpen(true)}>
          <Icon name="search" size={18} /> <span>{t("tabSearch")}</span> <kbd>Ctrl K</kbd>
        </button>
        <a href="#/settings" className={`account${active === "settings" ? " on" : ""}`}>
          <span className="avatar">{(email ?? "?").charAt(0).toUpperCase()}</span>
          <span className="who">
            <span>{email}</span>
            <small className={`dot-${status.kind}`}>
              {statusKey(status.kind) ? t(statusKey(status.kind) as never) : ""}
              {status.waiting > 0 ? ` · ${status.waiting}` : ""}
            </small>
          </span>
        </a>
      </nav>
      <main className="main" key="main">
        {banner && (
          <div className={`sync-bar ${banner.tone}`} role="status" aria-live="polite">
            <span>{t(banner.key, { count: banner.count })}</span>
            <button
              className="btn small ghost"
              onClick={() => {
                if (banner.action === "retry") void syncNow();
                else if (banner.action === "sign-in") go("/login");
                else location.reload();
              }}
            >
              {t(banner.actionKey)}
            </button>
          </div>
        )}
        {page === "" && <ChecklistPage />}
        {page === "calendar" && <CalendarPage />}
        {page === "focus" && <FocusPage />}
        {page === "plan" && <PlanPage />}
        {page === "plan-week" && <PlanWeekPage />}
        {page === "review" && <ReviewPage />}
        {page === "notes" && <NotesPage folderId={route[1] ?? null} />}
        {page === "tag" && route[1] && <NotesPage folderId={null} tag={route[1]} />}
        {page === "note" && route[1] && <NotePage key={route[1]} id={route[1]} item={route[2]} />}
        {page === "search" && <SearchPage />}
        {page === "ask" && (
          <ChatPage
            key={`${route[1] ?? ""}/${route[2] ?? ""}`}
            noteId={route[1] && route[1] !== "-" ? route[1] : undefined}
            first={route[2]}
          />
        )}
        {page === "settings" && <SettingsPage />}
        {page === "trash" && <TrashPage />}
        {page === "teams" && <TeamsPage />}
        {page === "team" && route[1] && <TeamPage key={route[1]} id={route[1]} />}
      </main>
      {paletteOpen && <Palette onClose={() => setPaletteOpen(false)} onOpenTask={setTask} />}
      {task && <TaskSheet key={task.id} task={task} onClose={() => setTask(null)} />}
      {helpOpen && <ShortcutsSheet onClose={() => setHelpOpen(false)} />}
    </div>
  );
}

/** Coming back from Google: trade the one-time code for a session. */
function useGoogleReturn(): void {
  const { session, ready } = useSession();
  const { t } = useT();
  useEffect(() => {
    if (!ready) return;
    const got = takeGoogleReturn();
    if (!got) return;
    const { back, verifier } = got;
    if (back.kind === "code") {
      session
        .signInWithGoogle(back.code, verifier)
        .then(() => {
          location.hash = "#/";
        })
        .catch(() => showToast(t("googleFailed")));
    } else if (back.kind === "error") {
      showToast(back.error === "sign_in_refused" ? t("googleNotLinked") : t("googleFailed"));
      location.hash = "#/login";
    }
  }, [ready]);
}

export function App() {
  const route = useRoute();
  useDocumentTitle(route);
  useGoogleReturn();
  const { ready, state } = useSession();
  useTheme();
  if (!ready) return <div className="splash" aria-busy="true" />;
  // a note link opens for anyone, signed in or not
  if (route[0] === "s" && route[1]) {
    return (
      <>
        <PublicNotePage token={route[1]} />
        <Toasts />
      </>
    );
  }
  // the links of the emails: they work whether or not this browser is signed in
  if ((route[0] === "confirm" || route[0] === "reset") && route[1]) {
    return (
      <>
        <ChoosePasswordPage
          key={route[1]}
          kind={route[0] === "confirm" ? "sign-up" : "reset"}
          token={route[1]}
        />
        <Toasts />
      </>
    );
  }
  const visitor = state !== "signed_in" && !__PREVIEW__;
  return (
    <>
      {visitor ? (
        route[0] === "login" ? (
          <Login />
        ) : route[0] === "forgot" ? (
          <RequestLinkPage kind="reset" />
        ) : route[0] === "sign-up" ? (
          <RequestLinkPage kind="sign-up" />
        ) : (
          <Landing />
        )
      ) : (
        <Shell route={["login", "forgot", "sign-up"].includes(route[0] ?? "") ? [] : route} />
      )}
      <Toasts />
      <ConfirmHost />
    </>
  );
}
