/**
 * Delete the account for good: the email typed again and the password. On success this browser is
 * signed out and its copy of the notes is wiped (the same as the phone's).
 */
import { useState } from "react";
import { errorKey } from "../../mobile/src/errors";
import { translate } from "../../mobile/src/i18n";
import { useT } from "../../mobile/src/store/provider";
import { forgetChats } from "./chat";
import { useSession } from "./sync";
import { go, Sheet } from "./ui";

export function DeleteAccountSheet({ onClose }: { onClose: () => void }) {
  const { t, lang } = useT();
  const { session, email: mine } = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (email.trim().toLowerCase() !== (mine ?? "").toLowerCase()) {
      setError(t("deleteAccountEmailWrong"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await session.eraseAccount(email.trim(), password);
      forgetChats();
      onClose();
      go("#/");
    } catch (e) {
      setError(translate(lang, errorKey(e)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet title={t("deleteAccount")} onClose={onClose}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p>{t("deleteAccountWarning")}</p>
        <input
          className="field"
          type="email"
          autoComplete="off"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder={t("deleteAccountEmail")}
          aria-label={t("deleteAccountEmail")}
        />
        <input
          className="field"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={t("currentPassword")}
          aria-label={t("currentPassword")}
        />
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div className="actions">
          <span className="grow" />
          <button type="button" className="btn ghost" onClick={onClose}>
            {t("cancel")}
          </button>
          <button
            type="submit"
            className="btn danger"
            disabled={busy || email.trim() === "" || password === ""}
          >
            {t("deleteAccountConfirm")}
          </button>
        </div>
      </form>
    </Sheet>
  );
}
