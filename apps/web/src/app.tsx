/** The web app: the public page and sign-in for visitors, and the app (tabs) once signed in. */
import { useEffect, useState } from "react";
import { useStoreQuery, useT } from "../../mobile/src/store/provider";
import { CalendarPage } from "./calendar";
import { ChecklistPage } from "./checklist";
import { Landing, Login } from "./landing";
import { NotePage } from "./note";
import { NotesPage } from "./notes";
import { SearchPage } from "./search";
import { SettingsPage, TrashPage } from "./settings";
import { useSession, useSyncStatus } from "./sync";
import { Toasts } from "./toast";
import { Icon } from "./ui";

declare const __PREVIEW__: boolean;

function useRoute(): string[] {
  const read = () =>
    location.hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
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
  { key: "search", icon: "search", label: "tabSearch" },
] as const;

function Shell({ route }: { route: string[] }) {
  const { t } = useT();
  const { email } = useSession();
  const status = useSyncStatus();
  const page = route[0] ?? "";
  const active = page === "note" || page === "tag" ? "notes" : page === "trash" ? "settings" : page;
  return (
    <div className="shell">
      <nav className="nav" aria-label="Main">
        <a className="brand" href="#/">
          <span className="logo">
            <Icon name="check" size={18} />
          </span>{" "}
          Notes
        </a>
        {TABS.map((tab) => (
          <a
            key={tab.key}
            href={`#/${tab.key}`}
            className={active === tab.key ? "on" : ""}
            aria-current={active === tab.key ? "page" : undefined}
          >
            <Icon name={tab.icon} size={20} /> <span>{t(tab.label)}</span>
          </a>
        ))}
        <div className="grow" />
        <a
          href="#/settings"
          aria-label={t("settings")}
          className={`account${active === "settings" ? " on" : ""}`}
        >
          <span className="avatar">{(email ?? "?").charAt(0).toUpperCase()}</span>
          <span className="who">
            <span>{email}</span>
            <small className={`dot-${status.kind}`}>
              {status.kind}
              {status.waiting > 0 ? ` · ${status.waiting}` : ""}
            </small>
          </span>
        </a>
      </nav>
      <main className="main" key="main">
        {page === "" && <ChecklistPage />}
        {page === "calendar" && <CalendarPage />}
        {page === "notes" && <NotesPage folderId={route[1] ?? null} />}
        {page === "tag" && route[1] && <NotesPage folderId={null} tag={route[1]} />}
        {page === "note" && route[1] && <NotePage key={route[1]} id={route[1]} />}
        {page === "search" && <SearchPage />}
        {page === "settings" && <SettingsPage />}
        {page === "trash" && <TrashPage />}
      </main>
    </div>
  );
}

export function App() {
  const route = useRoute();
  const { ready, state } = useSession();
  useTheme();
  if (!ready) return <div className="splash" aria-busy="true" />;
  if (state !== "signed_in" && !__PREVIEW__) return route[0] === "login" ? <Login /> : <Landing />;
  return (
    <>
      <Shell route={route[0] === "login" ? [] : route} />
      <Toasts />
    </>
  );
}
