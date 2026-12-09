/** Teams: yours, a new one, joining with a code; and one team's members and invitations. */
import { useEffect, useMemo, useState } from "react";
import { errorKey } from "../../mobile/src/errors";
import { translate } from "../../mobile/src/i18n";
import { useT } from "../../mobile/src/store/provider";
import {
  TeamsClient,
  cleanTeamName,
  extractCode,
  type Invitation,
  type Team,
  type TeamDetail,
} from "../../mobile/src/sync/teams";
import { ask } from "./confirm";
import { useSession } from "./sync";
import { showToast } from "./toast";
import { go, Icon, NameSheet } from "./ui";

function useTeams() {
  const { api } = useSession();
  return useMemo(() => new TeamsClient(api), [api]);
}

export function TeamsPage() {
  const { t, lang } = useT();
  const teams = useTeams();
  const [items, setItems] = useState<Team[] | null>(null);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fail = (e: unknown) => setError(translate(lang, errorKey(e)));
  const load = () => teams.list().then(setItems).catch(fail);
  useEffect(() => {
    void load();
  }, []);
  const run = (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    work()
      .catch(fail)
      .finally(() => setBusy(false));
  };
  return (
    <div className="page">
      <div className="crumbs">
        <a href="#/settings">{t("settings")}</a>
        <Icon name="chevron" size={12} />
      </div>
      <h2 className="title">{t("teams")}</h2>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {items?.length === 0 && <div className="sub">{t("noTeams")}</div>}
      {items && items.length > 0 && (
        <div className="card">
          {items.map((tm) => (
            <a key={tm.id} className="row link-row" href={`#/team/${tm.id}`}>
              <span className="tile">
                <Icon name="users" size={18} />
              </span>
              <span className="grow">
                <span className="name">{tm.name}</span>
                <span className="meta">
                  {tm.role === "owner" ? t("roleOwner") : t("roleMember")} ·{" "}
                  {t("memberCount", { count: tm.member_count })}
                </span>
              </span>
              <Icon name="chevron" size={16} />
            </a>
          ))}
        </div>
      )}
      <div className="label">{t("newTeam")}</div>
      <form
        className="add"
        onSubmit={(e) => {
          e.preventDefault();
          const clean = cleanTeamName(name);
          if (!clean) return setError(t("teamNameInvalid"));
          run(async () => {
            await teams.create(clean);
            setName("");
            await load();
          });
        }}
      >
        <input
          className="field"
          value={name}
          placeholder={t("teamName")}
          onChange={(e) => setName(e.target.value)}
        />
        <button className="btn" disabled={busy || name.trim() === ""}>
          {t("create")}
        </button>
      </form>
      <div className="label">{t("joinTeam")}</div>
      <form
        className="add"
        onSubmit={(e) => {
          e.preventDefault();
          const clean = extractCode(code);
          if (!clean) return setError(t("invalidCode"));
          run(async () => {
            await teams.join(clean);
            setCode("");
            await load();
          });
        }}
      >
        <input
          className="field"
          value={code}
          placeholder={t("invitationCode")}
          onChange={(e) => setCode(e.target.value)}
        />
        <button className="btn ghost" disabled={busy || code.trim() === ""}>
          {t("join")}
        </button>
      </form>
    </div>
  );
}

export function TeamPage({ id }: { id: string }) {
  const { t, lang, date } = useT();
  const { session } = useSession();
  const teams = useTeams();
  const [team, setTeam] = useState<TeamDetail | null>(null);
  const [invites, setInvites] = useState<Invitation[]>([]);
  const [fresh, setFresh] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const fail = (e: unknown) => setError(translate(lang, errorKey(e)));
  const load = async () => {
    const detail = await teams.get(id);
    setTeam(detail);
    setInvites(detail.role === "owner" ? await teams.invitations(id) : []);
  };
  useEffect(() => {
    load().catch(fail);
  }, [id]);
  const me = session.userId;
  const owner = team?.role === "owner";
  const act = (work: () => Promise<unknown>) => work().then(load).catch(fail);
  if (!team)
    return <div className="page">{error ? <div className="error">{error}</div> : null}</div>;
  return (
    <div className="page">
      <div className="crumbs">
        <a href="#/teams">{t("teams")}</a>
        <Icon name="chevron" size={12} />
      </div>
      <div className="hero">
        <h2 className="title grow">{team.name}</h2>
        {owner && (
          <button className="btn ghost small" onClick={() => setRenaming(true)}>
            {t("rename")}
          </button>
        )}
      </div>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {renaming && (
        <NameSheet
          title={t("renameTeam")}
          initial={team.name}
          submitLabel={t("save")}
          cancelLabel={t("cancel")}
          onSubmit={(v) => {
            const clean = cleanTeamName(v);
            if (clean) void act(() => teams.rename(id, clean));
          }}
          onClose={() => setRenaming(false)}
        />
      )}

      <div className="label">{t("members")}</div>
      <div className="card">
        {team.members.map((m) => (
          <div className="row" key={m.user_id}>
            <span className="avatar">{m.email.charAt(0).toUpperCase()}</span>
            <span className="grow">
              <span className="name">
                {m.user_id === me ? t("youSuffix", { email: m.email }) : m.email}
              </span>
              <span className="meta">{m.role === "owner" ? t("roleOwner") : t("roleMember")}</span>
            </span>
            {owner && m.user_id !== me && (
              <>
                <button
                  className="btn ghost small"
                  onClick={() =>
                    void act(() =>
                      teams.setRole(id, m.user_id, m.role === "owner" ? "member" : "owner"),
                    )
                  }
                >
                  {m.role === "owner" ? t("makeMember") : t("makeOwner")}
                </button>
                <button
                  className="btn danger small"
                  onClick={async () => {
                    if (await ask(t("confirmRemoveMember", { email: m.email })))
                      void act(() => teams.removeMember(id, m.user_id));
                  }}
                >
                  {t("removeFromTeam")}
                </button>
              </>
            )}
          </div>
        ))}
      </div>

      {owner && (
        <>
          <div className="label">{t("invitations")}</div>
          {fresh && (
            <div className="card banner" style={{ flexDirection: "column", alignItems: "stretch" }}>
              <div className="sub">{t("invitationCreated")}</div>
              <div className="add">
                <input
                  className="field"
                  readOnly
                  value={fresh}
                  onFocus={(e) => e.target.select()}
                />
                <button
                  className="btn ghost"
                  onClick={() =>
                    void navigator.clipboard.writeText(fresh).then(() => showToast(t("shareCode")))
                  }
                >
                  <Icon name="copy" size={16} />
                </button>
              </div>
            </div>
          )}
          {invites.length === 0 && !fresh && <div className="sub">{t("noInvitations")}</div>}
          {invites.length > 0 && (
            <div className="card">
              {invites.map((inv) => (
                <div className="row" key={inv.id}>
                  <span className="grow">
                    <span className="meta">
                      {t("expiresOn", { date: date(Date.parse(inv.expires_at)) })}
                    </span>
                  </span>
                  <button
                    className="btn danger small"
                    onClick={() => void act(() => teams.revokeInvitation(id, inv.id))}
                  >
                    {t("revoke")}
                  </button>
                </div>
              ))}
            </div>
          )}
          <button
            className="btn ghost"
            style={{ alignSelf: "flex-start" }}
            onClick={() =>
              void teams
                .invite(id)
                .then((n) => {
                  setFresh(n.code);
                  return load();
                })
                .catch(fail)
            }
          >
            <Icon name="plus" size={16} /> {t("inviteSomeone")}
          </button>
        </>
      )}

      <div className="label" />
      {me &&
        // the last owner cannot leave: they delete the team, or make someone else an owner first
        (!owner || team.members.filter((m) => m.role === "owner").length > 1) && (
          <button
            className="btn danger"
            style={{ alignSelf: "flex-start" }}
            onClick={async () => {
              if (await ask(t("confirmLeaveTeam", { team: team.name })))
                void teams
                  .removeMember(id, me)
                  .then(() => go("#/teams"))
                  .catch(fail);
            }}
          >
            {t("leaveTeam")}
          </button>
        )}
      {owner && (
        <button
          className="btn danger"
          style={{ alignSelf: "flex-start" }}
          onClick={async () => {
            if (await ask(t("confirmDeleteTeam", { team: team.name })))
              void teams
                .remove(id)
                .then(() => go("#/teams"))
                .catch(fail);
          }}
        >
          {t("deleteTeam")}
        </button>
      )}
    </div>
  );
}
