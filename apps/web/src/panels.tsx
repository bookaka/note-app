/** The online parts of a note: sharing, comments, version history and the AI summary. */
import { useEffect, useMemo, useState } from "react";
import { errorKey } from "../../mobile/src/errors";
import { translate } from "../../mobile/src/i18n";
import { useT } from "../../mobile/src/store/provider";
import { AiClient, type AiAnswer, type AiStatus } from "../../mobile/src/sync/ai";
import {
  CommentsClient,
  handleOf,
  insertMention,
  mentionCandidates,
  mentionQuery,
  mentionsIn,
  type NoteComment,
  type Person,
} from "../../mobile/src/sync/comments";
import { ApiError } from "../../mobile/src/sync/api";
import { LinksClient, linkAddress, type NoteLink } from "../../mobile/src/sync/links";
import { SharesClient, type Share } from "../../mobile/src/sync/shares";
import { TeamsClient, type Team, type TeamDetail } from "../../mobile/src/sync/teams";
import {
  diffLines,
  hasChanges,
  VersionsClient,
  versionText,
  type NoteVersion,
} from "../../mobile/src/versions";
import { useSession } from "./sync";
import { Icon, Sheet, isEnter } from "./ui";
import { ask } from "./confirm";
import { showToast } from "./toast";

function useFail() {
  const { lang } = useT();
  return (e: unknown) => translate(lang, errorKey(e));
}

const when = (iso: string) => new Date(iso).toLocaleString();

// ---- sharing (the owner) --------------------------------------------------------------------
/** The note's link: on or off, its address to copy, and the button to turn it off. */
function LinkSection({ noteId, onError }: { noteId: string; onError: (m: string | null) => void }) {
  const { t } = useT();
  const { api } = useSession();
  const fail = useFail();
  const links = useMemo(() => new LinksClient(api), [api]);
  const [link, setLink] = useState<NoteLink | null | undefined>(undefined);
  useEffect(() => {
    links
      .get(noteId)
      .then(setLink)
      .catch((e: unknown) => onError(fail(e)));
  }, [noteId, links]);
  if (link === undefined) return null;
  const address = link ? linkAddress(link, location.origin + location.pathname) : null;
  return (
    <div className="card link-box">
      <div className="row">
        <span className="grow">
          <span className="name">{t("linkTitle")}</span>
          <span className="meta">{t("linkHint")}</span>
        </span>
        {!link && (
          <button
            className="btn small"
            onClick={() =>
              links
                .create(noteId)
                .then(setLink)
                // a note that has not reached the server yet has nothing to link to
                .catch((e: unknown) =>
                  onError(
                    e instanceof ApiError && e.status === 404 ? t("shareNeedsSync") : fail(e),
                  ),
                )
            }
          >
            {t("linkCreate")}
          </button>
        )}
      </div>
      {link && address && (
        <div className="row">
          <input
            className="field grow"
            readOnly
            value={address}
            aria-label={t("linkTitle")}
            onFocus={(e) => e.currentTarget.select()}
          />
          <button
            className="btn small"
            onClick={() =>
              void navigator.clipboard
                .writeText(address)
                .then(() => showToast(t("linkCopied")))
                .catch(() => undefined)
            }
          >
            {t("linkCopy")}
          </button>
          <button
            className="btn danger small"
            onClick={() =>
              links
                .remove(noteId)
                .then(() => {
                  setLink(null);
                  showToast(t("linkOffDone"));
                })
                .catch((e: unknown) => onError(fail(e)))
            }
          >
            {t("linkOff")}
          </button>
        </div>
      )}
    </div>
  );
}

export function SharePanel({ noteId, onClose }: { noteId: string; onClose: () => void }) {
  const { t } = useT();
  const { api } = useSession();
  const fail = useFail();
  const shares = useMemo(() => new SharesClient(api), [api]);
  const teams = useMemo(() => new TeamsClient(api), [api]);
  const [list, setList] = useState<Share[] | null>(null);
  const [teamList, setTeamList] = useState<Team[]>([]);
  const [team, setTeam] = useState<TeamDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => {
    Promise.all([shares.list(noteId), teams.list()])
      .then(([s, tl]) => {
        setList(s);
        setTeamList(tl);
      })
      .catch((e: unknown) => setError(fail(e)));
  };
  useEffect(load, []);
  const pickTeam = (id: string) => {
    setTeam(null);
    if (id)
      teams
        .get(id)
        .then(setTeam)
        .catch((e: unknown) => setError(fail(e)));
  };
  const candidates = (team?.members ?? []).filter(
    (m) => !(list ?? []).some((s) => s.recipient_id === m.user_id),
  );
  return (
    <Sheet title={t("share")} onClose={onClose}>
      <div className="form">
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <LinkSection noteId={noteId} onError={setError} />
        {list?.length === 0 && <div className="sub">{t("notSharedYet")}</div>}
        {list && list.length > 0 && (
          <div className="card">
            {list.map((s) => (
              <div className="row" key={s.recipient_id}>
                <span className="grow">
                  <span className="name">{s.recipient_email}</span>
                  <span className="meta">{t("viaTeam", { team: s.team_name })}</span>
                </span>
                <button
                  className="btn danger small"
                  onClick={async () => {
                    if (await ask(t("confirmStopSharing", { email: s.recipient_email }))) {
                      shares
                        .remove(noteId, s.recipient_id)
                        .then(load)
                        .catch((e: unknown) => setError(fail(e)));
                    }
                  }}
                >
                  {t("stopSharing")}
                </button>
              </div>
            ))}
          </div>
        )}
        {teamList.length === 0 && list !== null && <div className="sub">{t("noTeams")}</div>}
        {teamList.length > 0 && (
          <label>
            <span className="label-s">{t("shareThroughTeam")}</span>
            <select
              className="field"
              aria-label={t("shareThroughTeam")}
              defaultValue=""
              onChange={(e) => pickTeam(e.target.value)}
            >
              <option value="">—</option>
              {teamList.map((tm) => (
                <option key={tm.id} value={tm.id}>
                  {tm.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {team && (
          <div>
            <div className="label-s">{t("shareWithMember")}</div>
            {candidates.length === 0 && <div className="sub">{t("noOtherMembers")}</div>}
            {candidates.map((m) => (
              <div className="step" key={m.user_id}>
                <span className="grow">{m.email}</span>
                <button
                  className="btn ghost small"
                  onClick={() =>
                    shares
                      .add(noteId, m.user_id, team.id)
                      .then(load)
                      .catch((e: unknown) => setError(fail(e)))
                  }
                >
                  {t("share")}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </Sheet>
  );
}

// ---- comments ---------------------------------------------------------------------------------
export function CommentsPanel({ noteId, onClose }: { noteId: string; onClose: () => void }) {
  const { t } = useT();
  const { api, session } = useSession();
  const fail = useFail();
  const client = useMemo(() => new CommentsClient(api), [api]);
  const [items, setItems] = useState<NoteComment[] | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<Person[]>([]);
  const [error, setError] = useState<string | null>(null);
  const load = () =>
    client
      .list(noteId)
      .then(setItems)
      .catch((e: unknown) => setError(fail(e)));
  useEffect(() => {
    void load();
    client
      .people(noteId)
      .then(setPeople)
      .catch(() => undefined);
  }, []);
  const q = mentionQuery(text);
  const suggestions = q === null ? [] : mentionCandidates(people, q, session.userId);
  const send = () => {
    if (text.trim() === "") return;
    client
      .add(noteId, text.trim(), mentionsIn(text, picked))
      .then(() => {
        setText("");
        setPicked([]);
        return load();
      })
      .catch((e: unknown) => setError(fail(e)));
  };
  return (
    <Sheet title={t("comments")} onClose={onClose}>
      <div className="form">
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        {items?.length === 0 && <div className="sub">{t("noComments")}</div>}
        {items && items.length > 0 && (
          <div className="card">
            {items.map((c) => (
              <div className="row" key={c.id} style={{ alignItems: "flex-start" }}>
                <span className="grow">
                  <span className="meta">
                    <b>{c.author ? handleOf(c.author.email) : t("formerMember")}</b> ·{" "}
                    {when(c.created_at)}
                  </span>
                  <span
                    className={c.removed ? "meta" : ""}
                    style={{ display: "block", whiteSpace: "pre-wrap" }}
                  >
                    {c.removed ? t("commentRemoved") : c.body}
                  </span>
                </span>
                {!c.removed && (
                  <button
                    className="icon-btn"
                    aria-label={t("remove")}
                    onClick={async () => {
                      if (await ask(t("removeCommentConfirm")))
                        client
                          .remove(noteId, c.id)
                          .then(load)
                          .catch((e: unknown) => setError(fail(e)));
                    }}
                  >
                    <Icon name="x" size={16} />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
        {suggestions.length > 0 && (
          <div className="chips">
            {suggestions.map((p) => (
              <button
                key={p.user_id}
                className="chip"
                onClick={() => {
                  setText(insertMention(text, p));
                  setPicked([...picked, p]);
                }}
              >
                @{handleOf(p.email)}
              </button>
            ))}
          </div>
        )}
        <div className="add">
          <input
            className="field"
            value={text}
            placeholder={t("writeComment")}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => isEnter(e) && send()}
          />
          <button className="btn" onClick={send} disabled={text.trim() === ""}>
            {t("send")}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

// ---- version history --------------------------------------------------------------------------
export function HistoryPanel({
  noteId,
  currentText,
  onRestore,
  onClose,
}: {
  noteId: string;
  currentText: string;
  onRestore: (state: Uint8Array) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const { api } = useSession();
  const fail = useFail();
  const client = useMemo(() => new VersionsClient(api), [api]);
  const [items, setItems] = useState<NoteVersion[] | null>(null);
  const [open, setOpen] = useState<{ v: NoteVersion; text: string; state: Uint8Array } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    client
      .list(noteId)
      .then(setItems)
      .catch((e: unknown) => setError(fail(e)));
  }, []);
  const show = (v: NoteVersion) =>
    client
      .state(noteId, v.id)
      .then((state) => setOpen({ v, state, text: versionText(state) }))
      .catch((e: unknown) => setError(fail(e)));
  return (
    <Sheet title={t("versionHistory")} onClose={onClose} wide>
      <div className="form">
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        {items?.length === 0 && <div className="sub">{t("noVersions")}</div>}
        {open ? (
          <>
            <div className="meta">{when(open.v.ended_at)}</div>
            <VersionDiff current={currentText} version={open.text} />
            <div className="actions">
              <button className="btn ghost" onClick={() => setOpen(null)}>
                {t("cancel")}
              </button>
              <span className="grow" />
              <button
                className="btn"
                onClick={async () => {
                  if (await ask(t("restoreVersionConfirm", { time: when(open.v.ended_at) }))) {
                    onRestore(open.state);
                    onClose();
                  }
                }}
              >
                {t("restoreVersion")}
              </button>
            </div>
          </>
        ) : (
          items &&
          items.length > 0 && (
            <div className="card">
              {items.map((v) => (
                <button className="row menu-row" key={v.id} onClick={() => void show(v)}>
                  <span className="grow">
                    <span className="name">{when(v.ended_at)}</span>
                    <span className="meta soft">{v.preview}</span>
                    <span className="meta">
                      {v.authors.map((a) => handleOf(a.email)).join(", ")}
                    </span>
                  </span>
                  <Icon name="chevron" size={16} />
                </button>
              ))}
            </div>
          )
        )}
      </div>
    </Sheet>
  );
}

/** What restoring a version would change: green comes back, red goes; or the version's whole text. */
function VersionDiff({ current, version }: { current: string; version: string }) {
  const { t } = useT();
  const [full, setFull] = useState(false);
  const lines = useMemo(() => diffLines(current, version), [current, version]);
  const changed = hasChanges(lines);
  if (!changed) {
    return (
      <>
        <div className="sub">{t("versionNoChanges")}</div>
        <pre className="version-text">{version || "—"}</pre>
      </>
    );
  }
  return (
    <>
      <div className="seg" role="group">
        <button className={full ? "" : "on"} aria-pressed={!full} onClick={() => setFull(false)}>
          {t("versionChanges")}
        </button>
        <button className={full ? "on" : ""} aria-pressed={full} onClick={() => setFull(true)}>
          {t("versionFullText")}
        </button>
      </div>
      {full ? (
        <pre className="version-text">{version || "—"}</pre>
      ) : (
        <>
          <div className="sub">{t("versionDiffHint")}</div>
          <div className="version-diff">
            {lines.map((l, i) => (
              <div key={i} className={`diff-${l.kind}`}>
                <span aria-hidden>{l.kind === "add" ? "+" : l.kind === "del" ? "−" : " "}</span>
                {l.text || " "}
              </div>
            ))}
          </div>
        </>
      )}
    </>
  );
}

// ---- AI summary -------------------------------------------------------------------------------
export function AiPanel({
  noteId,
  version,
  onClose,
}: {
  noteId: string;
  version: number;
  onClose: () => void;
}) {
  const { t } = useT();
  const { api } = useSession();
  const fail = useFail();
  const client = useMemo(() => new AiClient(api), [api]);
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [answer, setAnswer] = useState<AiAnswer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    client
      .status()
      .then(setStatus)
      .catch((e: unknown) => setError(fail(e)));
  }, []);
  const run = () => {
    setBusy(true);
    setError(null);
    client
      .summary(noteId)
      .then(setAnswer)
      .catch((e: unknown) => setError(fail(e)))
      .finally(() => setBusy(false));
  };
  return (
    <Sheet title={t("aiSummary")} onClose={onClose}>
      <div className="form">
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        {version === 0 && <div className="sub">{t("aiNeedsSync")}</div>}
        {status && !status.enabled && <div className="sub">{t("aiDisabled")}</div>}
        {status?.enabled && !status.consented && (
          <>
            <b>{t("aiConsentTitle")}</b>
            <p className="sub">{t("aiConsentBody")}</p>
            <button
              className="btn"
              onClick={() =>
                client
                  .consent(status.consent_version)
                  .then(() => client.status().then(setStatus))
                  .catch((e: unknown) => setError(fail(e)))
              }
            >
              {t("aiConsentAgree")}
            </button>
          </>
        )}
        {status?.enabled && status.consented && !answer && (
          <button className="btn" onClick={run} disabled={busy || version === 0}>
            {busy ? t("aiThinking") : t("aiSummary")}
          </button>
        )}
        {answer && (
          <>
            <div className="ai-answer">{answer.answer}</div>
            {answer.truncated && <div className="sub">{t("aiTruncated")}</div>}
          </>
        )}
      </div>
    </Sheet>
  );
}
