/** Settings: language, appearance, default reminder, account, connected apps; and the trash. */
import { forgetChats } from "./chat";
import { DeleteAccountSheet } from "./delete-account";
import { useEffect, useMemo, useState } from "react";
import { useStore, useStoreQuery, useT } from "../../mobile/src/store/provider";
import { ConnectionsClient, SCOPE_KEYS, type Connection } from "../../mobile/src/sync/connections";
import { defaultRemind } from "../../mobile/src/tasks/edit";
import { askNotifications, notificationsState } from "./notify";
import { buildBackup, importFiles } from "./backup";
import { disablePush, enablePush, pushState, type PushState } from "./push-web";
import { ocrEnabled, setOcrEnabled } from "./ocr-web";
import { showToast } from "./toast";
import { useSession, useSyncStatus } from "./sync";
import { sendReport } from "../../mobile/src/sync/diagnostics-send";
import { clearLog, readLog, reportFor } from "../../mobile/src/diagnostics";
import { Icon, download, go } from "./ui";
import { ask } from "./confirm";

export function SettingsPage() {
  const { t, lang } = useT();
  const store = useStore();
  const { email, session, api, state } = useSession();
  const status = useSyncStatus();
  const errors = useStoreQuery((s) => readLog(s).length);
  const theme = useStoreQuery((s) => s.getSetting("theme")) ?? "system";
  const language = useStoreQuery((s) => s.getSetting("language")) ?? "system";
  const remind = defaultRemind(useStoreQuery((s) => s.getSetting("defaultRemind")));
  const planOn = useStoreQuery((s) => s.getSetting("planAuto")) !== "off";
  const trashCount = useStoreQuery((s) => s.listTrash().length);
  const [items, setItems] = useState<Connection[] | null>(null);
  const client = useMemo(() => new ConnectionsClient(api), [api]);
  useEffect(() => {
    if (state === "signed_in")
      client
        .list()
        .then(setItems)
        .catch(() => setItems([]));
  }, [client, state]);
  const [notif, setNotif] = useState(notificationsState());
  const [ocr, setOcr] = useState(ocrEnabled());
  const [deleting, setDeleting] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [push, setPush] = useState<PushState>("off");
  useEffect(() => {
    void pushState().then(setPush);
  }, []);
  const when = (iso: string) => new Date(iso).toLocaleString();
  return (
    <div className="page">
      <h2 className="title">{t("settings")}</h2>

      <div className="label">{t("language")}</div>
      <div className="seg">
        {(["system", "vi", "en"] as const).map((l) => (
          <button
            key={l}
            className={language === l ? "on" : ""}
            onClick={() => store.setSetting("language", l)}
          >
            {l === "system"
              ? t("languageSystem").replace(/phone|điện thoại/i, "browser")
              : l === "vi"
                ? t("languageVi")
                : t("languageEn")}
          </button>
        ))}
      </div>

      <div className="label">{t("theme")}</div>
      <div className="seg">
        {(["system", "light", "dark"] as const).map((v) => (
          <button
            key={v}
            className={theme === v ? "on" : ""}
            onClick={() => store.setSetting("theme", v)}
          >
            {v === "system"
              ? t("languageSystem").replace(/phone|điện thoại/i, "browser")
              : v === "light"
                ? t("themeLight")
                : t("themeDark")}
          </button>
        ))}
      </div>

      <div className="label">{t("defaultRemind")}</div>
      <select
        className="field"
        aria-label={t("defaultRemind")}
        value={remind === null ? "none" : String(remind)}
        onChange={(e) => store.setSetting("defaultRemind", e.target.value)}
      >
        <option value="none">{t("remindNone")}</option>
        {[0, 5, 15, 60, 1440].map((m) => (
          <option key={m} value={m}>
            {m === 0
              ? t("remindAtStart")
              : m % 1440 === 0
                ? t("remindDays", { n: m / 1440 })
                : m % 60 === 0
                  ? t("remindHours", { n: m / 60 })
                  : t("remindMinutes", { n: m })}
          </option>
        ))}
      </select>

      <div className="label">{t("planAuto")}</div>
      <div className="seg">
        {(["on", "off"] as const).map((v) => (
          <button
            key={v}
            className={(planOn ? "on" : "off") === v ? "on" : ""}
            onClick={() => store.setSetting("planAuto", v)}
          >
            {t(v)}
          </button>
        ))}
      </div>

      <div className="label">{t("webNotifications")}</div>
      <div className="card row">
        <span className="grow">
          <span className="meta soft" style={{ whiteSpace: "normal" }}>
            {t("webNotificationsHint")}
          </span>
        </span>
        {notif === "granted" ? (
          <span className="chip">{t("webOn")}</span>
        ) : notif === "denied" ? (
          <span className="meta">{t("webBlocked")}</span>
        ) : notif === "unsupported" ? (
          <span className="meta">{t("webUnsupported")}</span>
        ) : (
          <button
            className="btn"
            onClick={() => void askNotifications().then(() => setNotif(notificationsState()))}
          >
            {t("webAllow")}
          </button>
        )}
      </div>

      <div className="label">{t("webPush")}</div>
      <div className="card row">
        <span className="grow">
          <span className="meta soft" style={{ whiteSpace: "normal" }}>
            {push === "unavailable"
              ? t("webPushUnavailable")
              : push === "unsupported"
                ? t("webUnsupported")
                : push === "denied"
                  ? t("webBlocked")
                  : t("webPushHint")}
          </span>
        </span>
        {(push === "off" || push === "on") && (
          <button
            className={push === "on" ? "btn ghost" : "btn"}
            onClick={() => {
              const run = push === "on" ? disablePush(api) : enablePush(api);
              run.then(setPush).catch(() => showToast(t("somethingWentWrong")));
            }}
          >
            {push === "on" ? t("webOn") : t("webAllow")}
          </button>
        )}
      </div>

      <div className="label">{t("webOcr")}</div>
      <label className="card row">
        <span className="grow">
          <span className="meta soft" style={{ whiteSpace: "normal" }}>
            {t("webOcrHint")}
          </span>
        </span>
        <input
          type="checkbox"
          checked={ocr}
          aria-label={t("webOcr")}
          onChange={(e) => {
            setOcrEnabled(e.target.checked);
            setOcr(e.target.checked);
          }}
        />
      </label>

      <div className="label">{t("webBackup")}</div>
      <div className="card">
        <button
          className="row menu-row"
          onClick={() => {
            const b = buildBackup(store);
            download(b.name, new Blob([b.bytes as BlobPart], { type: "application/zip" }));
            showToast(t("webBackupDone", { n: b.notes }));
          }}
        >
          <Icon name="download" size={18} /> {t("webExportAll")}
        </button>
        <label className="row menu-row" style={{ cursor: "pointer" }}>
          <Icon name="upload" size={18} />
          <span className="grow">{progress ?? t("webImportFiles")}</span>
          <input
            type="file"
            hidden
            multiple
            accept=".md,.markdown,.txt,.zip,.json,.enex,.html,.htm,.csv"
            disabled={progress !== null}
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = "";
              if (files.length === 0) return;
              setProgress("…");
              importFiles(store, files, (d, n) => setProgress(`${d}/${n}`))
                .then((r) =>
                  showToast(
                    (r.tasks > 0
                      ? t("webImportedWithTasks", { n: r.notes, tasks: r.tasks })
                      : t("webImported", { n: r.notes })) +
                      (r.skipped > 0 ? `. ${t("webImportedSkipped", { skipped: r.skipped })}` : ""),
                  ),
                )
                .catch(() => showToast(t("somethingWentWrong")))
                .finally(() => setProgress(null));
            }}
          />
        </label>
      </div>
      <div className="sub">{t("webBackupHint")}</div>

      <div className="label">{t("diagnostics")}</div>
      <div className="sub">{t("diagnosticsHint")}</div>
      <div className="actions">
        <span className="sub" role="status">
          {errors > 0 ? t("diagnosticsCount", { count: errors }) : t("diagnosticsNone")}
        </span>
        <span className="grow" />
        <button
          className="btn ghost small"
          onClick={() => {
            const report = reportFor(store, {
              app: "web",
              platform: navigator.userAgent.slice(0, 80),
              language: lang,
              sync: status.kind,
            });
            const done = () => showToast(t("diagnosticsCopied"));
            const clip = navigator.clipboard as Clipboard | undefined;
            if (!clip) return showToast(report.slice(0, 400));
            void clip.writeText(report).then(done, () => showToast(t("somethingWentWrong")));
          }}
        >
          {t("diagnosticsCopy")}
        </button>
        {state === "signed_in" && (
          <button
            className="btn ghost small"
            onClick={() =>
              sendReport(api, {
                app: "web",
                platform: "web",
                report: reportFor(store, {
                  app: "web",
                  platform: navigator.userAgent.slice(0, 80),
                  language: lang,
                  sync: status.kind,
                }),
              }).then(
                () => showToast(t("diagnosticsSent")),
                () => showToast(t("somethingWentWrong")),
              )
            }
          >
            {t("diagnosticsSend")}
          </button>
        )}
        {errors > 0 && (
          <button className="btn ghost small" onClick={() => clearLog(store)}>
            {t("clear")}
          </button>
        )}
      </div>

      <div className="label">{t("webShortcuts")}</div>
      <div className="sub">{t("webShortcutsText")}</div>
      <div className="sub">
        {t("webInstall")}: {t("webInstallHint")}
      </div>

      <div className="label">{t("account")}</div>
      <div className="card">
        <div className="row">
          <span className="grow">
            <span className="name">{email}</span>
          </span>
        </div>
        <button
          className="row menu-row"
          onClick={() => {
            void session.signOut().then(() => {
              forgetChats();
              go("#/");
            });
          }}
        >
          <Icon name="logout" size={18} /> {t("signOut")}
        </button>
        <button
          className="row menu-row"
          onClick={async () => {
            if (await ask(t("confirmSignOutEverywhere")))
              void session.signOutEverywhere().then(() => {
                forgetChats();
                go("#/");
              });
          }}
        >
          <Icon name="logout" size={18} /> {t("signOutEverywhere")}
        </button>
        <button className="row menu-row danger-text" onClick={() => setDeleting(true)}>
          <Icon name="trash" size={18} /> {t("deleteAccount")}
        </button>
      </div>
      {deleting && <DeleteAccountSheet onClose={() => setDeleting(false)} />}

      <div className="label">{t("teams")}</div>
      <a className="card row link-row" href="#/teams">
        <span className="tile">
          <Icon name="users" size={18} />
        </span>
        <span className="grow">
          <span className="name">{t("teams")}</span>
        </span>
        <Icon name="chevron" size={16} />
      </a>

      <div className="label">{t("trash")}</div>
      <a className="card row link-row" href="#/trash">
        <span className="tile">
          <Icon name="trash" size={18} />
        </span>
        <span className="grow">
          <span className="name">{t("trash")}</span>
          <span className="meta">
            {trashCount > 0 ? t("noteCount", { count: trashCount }) : t("trashEmpty")}
          </span>
        </span>
        <Icon name="chevron" size={16} />
      </a>

      <div className="label">{t("connectedApps")}</div>
      <p className="sub" style={{ margin: 0 }}>
        {t("connectedAppsHint")}
      </p>
      {items === null ? null : items.length === 0 ? (
        <div className="sub">{t("connectedNone")}</div>
      ) : (
        <div className="card">
          {items.map((c) => (
            <div className="row" key={c.id}>
              <span className="tile">
                <Icon name="link" size={18} />
              </span>
              <span className="grow">
                <span className="name">{c.client_name}</span>
                <span className="meta">
                  {c.scopes
                    .map((s) => t(SCOPE_KEYS[s as keyof typeof SCOPE_KEYS] ?? "scopeNotesRead"))
                    .join(" · ")}
                </span>
                <span className="meta">
                  {t("connectedOn", { when: when(c.created_at) })}
                  {c.last_used_at ? ` · ${t("lastUsed", { when: when(c.last_used_at) })}` : ""}
                </span>
              </span>
              <button
                className="btn danger small"
                onClick={async () => {
                  if (
                    await ask(
                      `${t("disconnectApp", { name: c.client_name })}\n${t("disconnectHint")}`,
                    )
                  ) {
                    void client
                      .revoke(c.id)
                      .then(() => setItems((cur) => (cur ?? []).filter((x) => x.id !== c.id)));
                  }
                }}
              >
                {t("disconnect")}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function TrashPage() {
  const { t } = useT();
  const store = useStore();
  const items = useStoreQuery((s) => s.listTrash());
  return (
    <div className="page">
      <div className="crumbs">
        <a href="#/settings">{t("settings")}</a>
        <Icon name="chevron" size={12} />
      </div>
      <h2 className="title">{t("trash")}</h2>
      {items.length === 0 && (
        <div className="empty">
          <div>{t("trashEmpty")}</div>
        </div>
      )}
      {items.length > 0 && (
        <div className="card">
          {items.map((it) => (
            <div className="row" key={`${it.kind}${it.id}`}>
              <span className="tile">
                <Icon name={it.kind === "folder" ? "folder" : "note"} size={18} />
              </span>
              <span className="grow">
                <span className="name">{it.label.trim() || t("emptyNote")}</span>
                <span className="meta">
                  {t("daysLeft", { count: it.daysLeft })}
                  {it.kind === "folder" ? ` · ${t("noteCount", { count: it.noteCount })}` : ""}
                </span>
              </span>
              <button
                className="btn ghost small"
                onClick={() =>
                  it.kind === "folder" ? store.restoreFolder(it.id) : store.restoreNote(it.id)
                }
              >
                {t("restore")}
              </button>
              <button
                className="btn danger small"
                onClick={async () => {
                  if (!(await ask(t("confirmDeleteForever")))) return;
                  if (it.kind === "folder") store.purgeFolder(it.id);
                  else store.purgeNote(it.id);
                }}
              >
                {t("deleteForever")}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
