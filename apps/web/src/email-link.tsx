/**
 * Accounts by email on the web: asking for a link (forgotten password, new account) and the pages the
 * links open (#/reset/<token>, #/confirm/<token>), where the password is chosen.
 */
import { useState, type FormEvent, type ReactNode } from "react";
import { errorKey } from "../../mobile/src/errors";
import type { MessageKey } from "../../mobile/src/i18n";
import { newPasswordProblem } from "../../mobile/src/password-rule";
import { useT } from "../../mobile/src/store/provider";
import { ApiError } from "../../mobile/src/sync/api";
import { LanguageSwitch } from "./language-switch";
import { useSession } from "./sync";
import { showToast } from "./toast";
import { Icon, go } from "./ui";

/** The card in the middle of an empty page that every sign-in step uses. */
function AuthPage({
  back,
  title,
  onSubmit,
  children,
}: {
  back: string;
  title: string;
  onSubmit?: () => void;
  children: ReactNode;
}) {
  const { t } = useT();
  return (
    <div className="login-wrap">
      <div className="l-actions login-top">
        <a className="btn ghost small" href={back}>
          <Icon name="chevronLeft" size={16} /> {t("webBack")}
        </a>
        <LanguageSwitch />
      </div>
      <form
        className="login"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          onSubmit?.();
        }}
      >
        <img className="logo big" src="icon.svg" alt="" width={52} height={52} />
        <h1>{title}</h1>
        {children}
      </form>
    </div>
  );
}

/** Asks for the email address and has the server send the link. */
export function RequestLinkPage({ kind }: { kind: "sign-up" | "reset" }) {
  const { t, lang } = useT();
  const { session } = useSession();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  const signUp = kind === "sign-up";
  if (sent) {
    return (
      <AuthPage back="#/login" title={t("checkEmailTitle")}>
        <p className="sub" role="status">
          {t(signUp ? "checkEmailSignUp" : "checkEmailReset", { email: email.trim() })}
        </p>
        <a className="btn big" href="#/login">
          {t("backToSignIn")}
        </a>
      </AuthPage>
    );
  }
  const submit = () => {
    setBusy(true);
    setError(null);
    session
      .requestEmailLink(kind, email, lang)
      .then(() => setSent(true))
      .catch((e: unknown) => setError(errorKey(e)))
      .finally(() => setBusy(false));
  };
  return (
    <AuthPage back="#/login" title={t(signUp ? "createAccount" : "forgotTitle")} onSubmit={submit}>
      <p className="sub">{t(signUp ? "signUpHint" : "forgotHint")}</p>
      <label>
        <span className="label-s">{t("email")}</span>
        <input
          className="field"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoFocus
        />
      </label>
      {error && (
        <div className="error" role="alert">
          {t(error)}
        </div>
      )}
      <button className="btn big" disabled={busy || email.trim() === ""}>
        {t("sendLink")}
      </button>
    </AuthPage>
  );
}

/** The page of a link: a new password, typed twice. */
export function ChoosePasswordPage({ kind, token }: { kind: "sign-up" | "reset"; token: string }) {
  const { t } = useT();
  const { session, state, email } = useSession();
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState<MessageKey | null>(null);
  const [busy, setBusy] = useState(false);
  const signUp = kind === "sign-up";
  if (signUp && state === "signed_in" && !busy) {
    return (
      <AuthPage back="#/" title={t("createAccount")}>
        <p className="sub">{t("signOutToSignUp", { email: email ?? "" })}</p>
        <a className="btn big" href="#/">
          {t("openTheApp")}
        </a>
      </AuthPage>
    );
  }
  const submit = () => {
    const problem = newPasswordProblem(password, again);
    setError(problem);
    if (problem) return;
    setBusy(true);
    (signUp ? session.confirmSignUp(token, password) : session.confirmReset(token, password)).then(
      () => {
        if (!signUp) showToast(t("passwordResetDone"));
        go(signUp ? "#/" : "#/login");
      },
      (e: unknown) => {
        const taken = e instanceof ApiError && e.code === "account_exists";
        setError(taken ? "signUpExists" : errorKey(e));
        setBusy(false);
      },
    );
  };
  return (
    <AuthPage
      back="#/login"
      title={t(signUp ? "choosePassword" : "chooseNewPassword")}
      onSubmit={submit}
    >
      <label>
        <span className="label-s">{t(signUp ? "password" : "newPassword")}</span>
        <input
          className="field"
          type="password"
          autoComplete="new-password"
          aria-describedby="password-rule"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoFocus
        />
      </label>
      <label>
        <span className="label-s">{t("repeatPassword")}</span>
        <input
          className="field"
          type="password"
          autoComplete="new-password"
          value={again}
          onChange={(e) => setAgain(e.target.value)}
        />
      </label>
      <div className="sub" id="password-rule">
        {t("passwordRule")}
      </div>
      {error && (
        <div className="error" role="alert">
          {t(error)}
        </div>
      )}
      <button className="btn big" disabled={busy || !password || !again}>
        {t(signUp ? "createAccount" : "savePassword")}
      </button>
      {error === "emailLinkInvalid" && (
        <a className="btn ghost big" href={signUp ? "#/sign-up" : "#/forgot"}>
          {t("sendLink")}
        </a>
      )}
    </AuthPage>
  );
}
