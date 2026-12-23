/** The public page: what the app is, what it does and where to sign in. */
import { useEffect, useState, type FormEvent } from "react";
import { errorKey } from "../../mobile/src/errors";
import { translate, type MessageKey } from "../../mobile/src/i18n";
import { useT } from "../../mobile/src/store/provider";
import { ApiError } from "../../mobile/src/sync/api";
import type { AuthOptions } from "../../mobile/src/sync/session";
import { newPkce, rememberVerifier, webRedirect } from "./google-web";
import { LanguageSwitch } from "./language-switch";
import { useSession } from "./sync";
import { Icon, go } from "./ui";

const FEATURES: { icon: string; title: MessageKey; text: MessageKey }[] = [
  { icon: "task", title: "webFeat1Title", text: "webFeat1Text" },
  { icon: "note", title: "webFeat2Title", text: "webFeat2Text" },
  { icon: "cloud", title: "webFeat3Title", text: "webFeat3Text" },
  { icon: "users", title: "webFeat4Title", text: "webFeat4Text" },
  { icon: "mic", title: "webFeat5Title", text: "webFeat5Text" },
  { icon: "link", title: "webFeat6Title", text: "webFeat6Text" },
];

const STEPS: { title: MessageKey; text: MessageKey }[] = [
  { title: "webStep1Title", text: "webStep1Text" },
  { title: "webStep2Title", text: "webStep2Text" },
  { title: "webStep3Title", text: "webStep3Text" },
];

function Preview() {
  const { t } = useT();
  return (
    <div className="preview" aria-hidden="true">
      <div className="pv-head">
        <svg width="64" height="64" viewBox="0 0 74 74">
          <circle cx="37" cy="37" r="31" fill="none" stroke="var(--fill)" strokeWidth="8" />
          <circle
            cx="37"
            cy="37"
            r="31"
            fill="none"
            stroke="var(--accent)"
            strokeWidth="8"
            strokeLinecap="round"
            strokeDasharray="195"
            strokeDashoffset="97"
            transform="rotate(-90 37 37)"
          />
        </svg>
        <div>
          <div className="sub">{t("webPreviewToday")}</div>
          <b style={{ fontSize: 22 }}>2/4</b>
        </div>
      </div>
      <div className="card">
        {[
          ["webPreviewTask1", "08:00", true],
          ["webPreviewTask2", "14:00 – 15:00", false],
          ["webPreviewTask3", "20:00", false],
        ].map(([k, time, done]) => (
          <div className="row" key={String(k)}>
            <span className={`tick${done ? " done" : ""}`}>
              {done ? <Icon name="check" size={14} /> : null}
            </span>
            <div className="grow">
              <div className={`name${done ? " done-text" : ""}`}>{t(k as MessageKey)}</div>
              <div className="meta" style={{ color: "var(--accent)" }}>
                {String(time)}
              </div>
            </div>
          </div>
        ))}
      </div>
      <div className="card pv-note">
        <Icon name="note" />
        <b>{t("webPreviewNote")}</b>
        <span className="meta">▤ 3</span>
      </div>
    </div>
  );
}

/** Sections fade up as they scroll into view. */
function useReveal(): void {
  useEffect(() => {
    const els = document.querySelectorAll<HTMLElement>(".reveal");
    if (typeof IntersectionObserver === "undefined") {
      els.forEach((el) => el.classList.add("in"));
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            e.target.classList.add("in");
            io.unobserve(e.target);
          }
        }
      },
      { threshold: 0.15 },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);
}

/** What this server offers visitors; null until it has answered. */
function useAuthOptions(): AuthOptions | null {
  const { session } = useSession();
  const [options, setOptions] = useState<AuthOptions | null>(null);
  useEffect(() => {
    let here = true;
    void session.authOptions().then((o) => here && setOptions(o));
    return () => {
      here = false;
    };
  }, [session]);
  return options;
}

export function Landing() {
  const signUp = useAuthOptions()?.signUp === true;
  useReveal();
  const { t } = useT();
  const toLogin = () => go("#/login");
  return (
    <div className="landing">
      <header className="l-nav">
        <a className="brand" href="#/">
          <img className="logo" src="icon.svg" alt="" width={32} height={32} /> calmnote
        </a>
        <nav>
          <a href="#features">{t("webNavFeatures")}</a>
          <a href="#how">{t("webNavHow")}</a>
        </nav>
        <div className="l-actions">
          <LanguageSwitch />
          <button className="btn" onClick={toLogin}>
            {t("webCtaSignIn")}
          </button>
        </div>
      </header>

      <section className="hero-sec">
        <div className="hero-copy">
          <h1>{t("webHeroTitle")}</h1>
          <p>{t("webHeroText")}</p>
          <div className="cta">
            <button className="btn big" onClick={toLogin}>
              {t("webCtaSignIn")}
            </button>
            <a
              className="btn ghost big"
              href="#features"
              onClick={(e) => {
                e.preventDefault();
                document.getElementById("features")?.scrollIntoView({ behavior: "smooth" });
              }}
            >
              {t("webCtaFeatures")}
            </a>
          </div>
          <div className="sub">
            {signUp ? <a href="#/sign-up">{t("createAccount")}</a> : t("webFooterNote")}
          </div>
        </div>
        <Preview />
      </section>

      <section id="features" className="l-sec">
        <h2 className="reveal">{t("webNavFeatures")}</h2>
        <div className="grid">
          {FEATURES.map((f) => (
            <article
              className="feat reveal"
              key={f.title}
              style={{ ["--d" as string]: `${FEATURES.indexOf(f) * 0.07}s` }}
            >
              <span className="feat-icon">
                <Icon name={f.icon} size={22} />
              </span>
              <h3>{t(f.title)}</h3>
              <p>{t(f.text)}</p>
            </article>
          ))}
        </div>
      </section>

      <section id="how" className="l-sec">
        <h2>{t("webHowTitle")}</h2>
        <ol className="steps">
          {STEPS.map((s, i) => (
            <li
              className="reveal"
              key={s.title}
              style={{ ["--d" as string]: `${STEPS.indexOf(s) * 0.1}s` }}
            >
              <span className="step-num">{i + 1}</span>
              <h3>{t(s.title)}</h3>
              <p>{t(s.text)}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="l-sec band reveal">
        <h2>{t("webAppsTitle")}</h2>
        <p>{t("webAppsText")}</p>
        <button className="btn big" onClick={toLogin}>
          {t("webCtaSignIn")}
        </button>
      </section>

      <footer className="l-foot">
        <span>© calmnote</span>
        {!signUp && <span>{t("webFooterNote")}</span>}
      </footer>
    </div>
  );
}

export function Login() {
  const { t, lang } = useT();
  const { session } = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const options = useAuthOptions();
  // Google: go to the page the server names; the way back is handled when the app starts.
  const google = async () => {
    setBusy(true);
    setError(null);
    try {
      const pkce = await newPkce();
      rememberVerifier(pkce.verifier);
      location.assign(await session.googleStart(webRedirect(), pkce.challenge));
    } catch (err) {
      setError(
        translate(
          lang,
          err instanceof ApiError && err.status === 404 ? "googleUnavailable" : errorKey(err),
        ),
      );
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    session
      .signIn(email.trim(), password)
      .then(() => go("#/"))
      .catch((err: unknown) => setError(translate(lang, errorKey(err))))
      .finally(() => setBusy(false));
  };
  return (
    <div className="login-wrap">
      <div className="l-actions login-top">
        <a className="btn ghost small" href="#/">
          <Icon name="chevronLeft" size={16} /> {t("webBack")}
        </a>
        <LanguageSwitch />
      </div>
      <form className="login" onSubmit={submit}>
        <img className="logo big" src="icon.svg" alt="" width={52} height={52} />
        <h1>{t("webLoginTitle")}</h1>
        <p className="sub">{t("webLoginHint")}</p>
        <label>
          <span className="label-s">{t("email")}</span>
          <input
            className="field"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoFocus
          />
        </label>
        <label>
          <span className="label-s">{t("password")}</span>
          <input
            className="field"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <button className="btn big" disabled={busy || !email || !password}>
          {t("signIn")}
        </button>
        <button
          type="button"
          className="btn ghost big"
          disabled={busy}
          onClick={() => void google()}
        >
          <Icon name="globe" size={18} /> {t("signInWithGoogle")}
        </button>
        {(options?.passwordReset || options?.signUp) && (
          <div className="login-links">
            {options.passwordReset && <a href="#/forgot">{t("forgotPassword")}</a>}
            {options.signUp && <a href="#/sign-up">{t("createAccount")}</a>}
          </div>
        )}
        {!options?.signUp && (
          <div className="sub" style={{ textAlign: "center" }}>
            {t("webFooterNote")}
          </div>
        )}
      </form>
    </div>
  );
}
