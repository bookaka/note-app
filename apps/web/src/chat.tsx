/**
 * Chat with your notes (web): the same chat as the phone's. The server finds the passages of your
 * notes that bear on a question, sends only those to the AI service and checks the answer: every
 * point cites a note and quotes it, so it can be opened and verified. When the notes do not hold the
 * answer the chat says so. What the AI adds from its own knowledge is shown apart, marked as not
 * from the notes, and only when "let the AI add suggestions" is on.
 *
 * Route: #/ask, #/ask/<noteId> (one note only; "-" for all notes), #/ask/<noteId or ->/<question>.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { errorKey } from "../../mobile/src/errors";
import { translate } from "../../mobile/src/i18n";
import { useStore, useT } from "../../mobile/src/store/provider";
import { AiClient, type AiStatus } from "../../mobile/src/sync/ai";
import { ApiError, NetworkError } from "../../mobile/src/sync/api";
import {
  citation,
  MAX_QUESTION_CHARS,
  replyText,
  requestsLeft,
  wireMessages,
  type ChatReply,
  type ChatTurn,
} from "../../mobile/src/sync/chat";
import { historyScope, parseHistory, withConversation } from "../../mobile/src/sync/chat-history";
import { useSession } from "./sync";
import { TaskSheet } from "./task-sheet";

/** Where the kept conversations are (this browser only; removed at sign-out). */
export const CHAT_HISTORY_KEY = "calmnote.chat";

function readKept(): string | null {
  try {
    return window.localStorage.getItem(CHAT_HISTORY_KEY);
  } catch {
    return null;
  }
}

export function forgetChats(): void {
  try {
    window.localStorage.removeItem(CHAT_HISTORY_KEY);
  } catch {
    // storage may be blocked
  }
}

let turnCounter = 0;
const nextId = () => `t${++turnCounter}`;

export function ChatPage({ noteId, first }: { noteId?: string; first?: string }) {
  const { t, lang } = useT();
  const store = useStore();
  const { api, state } = useSession();
  const client = useMemo(() => new AiClient(api), [api]);
  const [status, setStatus] = useState<AiStatus | null>(null);
  const scope = historyScope(noteId);
  // a question brought from the search page starts a fresh conversation; otherwise the kept one shows
  const [turns, setTurns] = useState<ChatTurn[]>(() =>
    first && first.trim() !== "" ? [] : (parseHistory(readKept())[scope] ?? []),
  );
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [allowExtra, setAllowExtra] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // the words of a point being made into a task: the task sheet opens to be read and confirmed
  const [taskFrom, setTaskFrom] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const started = useRef(false);
  const scoped = noteId ? store.getNote(noteId) : null;

  const explain = (e: unknown): string => {
    if (e instanceof NetworkError) return t("aiNeedsNetwork");
    if (e instanceof ApiError) {
      if (e.code === "ai_disabled") return t("aiDisabled");
      if (e.code === "ai_cap_reached") return t("aiCapReached");
      if (e.code === "ai_unavailable") return t("aiUnavailable");
      if (e.status === 404) return t("aiNoReadableNotes");
    }
    return translate(lang, errorKey(e));
  };

  useEffect(() => {
    if (state !== "signed_in") return;
    client
      .status()
      .then(setStatus)
      .catch((e: unknown) => setError(explain(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, state]);

  useEffect(() => {
    try {
      window.localStorage.setItem(CHAT_HISTORY_KEY, withConversation(readKept(), scope, turns));
    } catch {
      // storage may be blocked: the chat still works
    }
  }, [scope, turns]);

  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "end" });
  }, [turns, busy]);

  const send = async (text: string, extra = allowExtra) => {
    const q = text.trim();
    if (!q || busy) return;
    const asked: ChatTurn[] = [...turns, { id: nextId(), role: "user", text: q }];
    setTurns(asked);
    setInput("");
    setBusy(true);
    setError(null);
    try {
      const reply = await client.chat(wireMessages(asked), { noteId, allowExtra: extra });
      setTurns((cur) => [
        ...cur,
        { id: nextId(), role: "assistant", text: replyText(reply), reply },
      ]);
    } catch (e) {
      setError(explain(e));
      setTurns((cur) => [
        ...cur,
        { id: nextId(), role: "assistant", text: t("chatFailed"), failed: true },
      ]);
    } finally {
      setBusy(false);
      void client
        .status()
        .then(setStatus)
        .catch(() => undefined);
    }
  };

  const ready = status?.enabled === true && status.consented;
  useEffect(() => {
    if (!ready || started.current || !first || first.trim() === "") return;
    started.current = true;
    void send(first);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, first]);

  if (state !== "signed_in") {
    return (
      <div className="page">
        <h2 className="title">{t("askAi")}</h2>
        <p className="sub">{t("aiSignIn")}</p>
      </div>
    );
  }

  return (
    <div className="page chat">
      <h2 className="title">{t("askAi")}</h2>
      {scoped && (
        <div className="sub">{t("chatAboutNote", { title: scoped.title || t("untitled") })}</div>
      )}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {status && !status.enabled && <div className="sub">{t("aiDisabled")}</div>}
      {status?.enabled && !status.consented && (
        <div className="card pad">
          <b>{t("aiConsentTitle")}</b>
          <p className="sub">{t("aiConsentBody")}</p>
          <button
            className="btn"
            onClick={() =>
              client
                .consent(status.consent_version)
                .then(() => client.status().then(setStatus))
                .catch((e: unknown) => setError(explain(e)))
            }
          >
            {t("aiConsentAgree")}
          </button>
        </div>
      )}
      {ready && (
        <>
          <div className="chat-log" aria-live="polite">
            {turns.length === 0 && (
              <div className="chat-empty">
                <p className="sub">{t("chatEmpty")}</p>
                {(
                  [
                    "chatExample1",
                    "chatExample2",
                    "chatExample3",
                    "chatExample4",
                    "chatExample5",
                  ] as const
                ).map((k) => (
                  <button key={k} className="chat-example" onClick={() => void send(t(k))}>
                    {t(k)}
                  </button>
                ))}
              </div>
            )}
            {turns.map((turn) =>
              turn.role === "user" ? (
                <div key={turn.id} className="chat-user">
                  {turn.text}
                </div>
              ) : (
                <Answer
                  key={turn.id}
                  turn={turn}
                  onAddTask={setTaskFrom}
                  extraAllowed={allowExtra}
                  onTryExtra={() => {
                    const q = [...turns].reverse().find((x) => x.role === "user")?.text;
                    if (q) {
                      setAllowExtra(true);
                      void send(q, true);
                    }
                  }}
                />
              ),
            )}
            {busy && <div className="sub">{t("aiThinking")}</div>}
            <div ref={end} />
          </div>
          <div className="chat-bar">
            <label className="chat-extra-switch">
              <input
                type="checkbox"
                checked={allowExtra}
                onChange={(e) => setAllowExtra(e.target.checked)}
              />
              <span>
                <b>{t("chatAllowExtra")}</b>
                <span className="sub"> {t("chatAllowExtraHint")}</span>
              </span>
            </label>
            <form
              className="chat-form"
              onSubmit={(e) => {
                e.preventDefault();
                void send(input);
              }}
            >
              <input
                className="field"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={t("chatPlaceholder")}
                maxLength={MAX_QUESTION_CHARS}
                aria-label={t("chatPlaceholder")}
              />
              <button className="btn" type="submit" disabled={busy || input.trim() === ""}>
                {t("chatSend")}
              </button>
            </form>
            {status?.enabled && requestsLeft(status.usage) !== null && (
              <div className="sub" role="status">
                {(() => {
                  const left = requestsLeft(status.usage) ?? 0;
                  return left === 0
                    ? t("chatLeftNone")
                    : left === 1
                      ? t("chatLeftOne")
                      : t("chatLeftToday", { count: left });
                })()}
              </div>
            )}
            {turns.length > 0 && (
              <button
                className="linkish"
                onClick={() => {
                  setTurns([]);
                  setAllowExtra(false);
                }}
              >
                {t("chatNew")}
              </button>
            )}
          </div>
        </>
      )}
      {taskFrom !== null && <TaskSheet initialTitle={taskFrom} onClose={() => setTaskFrom(null)} />}
    </div>
  );
}

function Answer({
  turn,
  extraAllowed,
  onTryExtra,
  onAddTask,
}: {
  turn: ChatTurn;
  extraAllowed: boolean;
  onTryExtra: () => void;
  onAddTask: (words: string) => void;
}) {
  const { t } = useT();
  if (turn.failed || !turn.reply) return <div className="chat-bot sub">{turn.text}</div>;
  const reply: ChatReply = turn.reply;
  return (
    <div className="chat-bot">
      {reply.refused && <p>{t("chatRefused")}</p>}
      {!reply.refused && !reply.found && (
        <>
          <p>{t("chatNotFound")}</p>
          {!extraAllowed && reply.extra === "" && (
            <button className="linkish" onClick={onTryExtra}>
              {t("chatTryExtra")}
            </button>
          )}
        </>
      )}
      {reply.found &&
        reply.points.map((pt, i) => (
          <div key={i} className="chat-point">
            <p>
              {pt.text} <span className="chat-cite">{citation(pt)}</span>
            </p>
            <p className="chat-quote">
              {t("chatInNote")}: “{pt.quote}”
            </p>
            <button className="linkish" onClick={() => onAddTask(pt.quote)}>
              {t("chatAddTask")}
            </button>
          </div>
        ))}
      {reply.found && reply.sources.length > 0 && (
        <div className="chat-sources">
          <span className="sub">{t("chatSources")}</span>
          {reply.sources.map((s) => (
            <a key={s.n} href={`#/note/${s.note_id}`}>
              [{s.n}] {s.title || t("untitled")}
            </a>
          ))}
        </div>
      )}
      {!reply.refused && reply.extra !== "" && (
        <div className="chat-extra">
          <b>{t("chatExtraLabel")}</b>
          <p>{reply.extra}</p>
          <span className="sub">{t("chatExtraHint")}</span>
        </div>
      )}
    </div>
  );
}
