"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { openFeedback } from "@/lib/feedback";
import { setAccount, useAccount } from "@/lib/account";
import { client, type Account, type Invitation } from "@/lib/api";

import { BotCheck } from "./bot-check";
import { BrandMark, GoogleMark } from "./icons";
import { ThemePicker } from "./theme-picker";

export const MIN_PASSWORD = 10;

/** A password, which can be looked at while typing. */
export function PasswordField({
  label,
  hint,
  value,
  onChange,
  isNew = false,
  autoFocus,
  className = "wide",
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (value: string) => void;
  /** Chosen now, rather than known already. */
  isNew?: boolean;
  autoFocus?: boolean;
  className?: string;
}) {
  const [shown, setShown] = useState(false);
  return (
    <label className={className}>
      {label}
      <span className="passwordField">
        <input
          aria-label={label}
          autoFocus={autoFocus}
          required
          type={shown ? "text" : "password"}
          value={value}
          minLength={isNew ? MIN_PASSWORD : undefined}
          maxLength={200}
          autoComplete={isNew ? "new-password" : "current-password"}
          autoCapitalize="none"
          spellCheck={false}
          onChange={(event) => onChange(event.target.value)}
        />
        <button type="button" className="textButton" aria-label={shown ? "Hide password" : "Show password"} onClick={() => setShown(!shown)}>
          {shown ? "Hide" : "Show"}
        </button>
      </span>
      {isNew && <small>At least {MIN_PASSWORD} characters.{hint && ` ${hint}`}</small>}
    </label>
  );
}

/** Goes to Google and comes back signed in, with a new account if there was none. */
function GoogleButton({ invitation }: { invitation?: string }) {
  const account = useAccount();
  const [leaving, setLeaving] = useState(false);
  const { error, submit } = useSubmit(async () => {
    setLeaving(true);
    try {
      const { pathname, search } = window.location;
      const { url } = await client.startGoogle({ to: pathname === "/join" ? "/" : pathname + search, invitation });
      window.location.assign(url);
    } catch (caught) {
      setLeaving(false);
      throw caught;
    }
  });
  if (!account?.google) return null;
  return (
    <form className="googleForm" onSubmit={submit}>
      <button className="googleButton" disabled={leaving}>
        <GoogleMark />
        Continue with Google
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <p className="orLine">or with your email</p>
    </form>
  );
}

/** How it went with Google. */
export function Notice() {
  const notice = useAccount()?.notice;
  return notice ? (
    <p className="error" role="alert">
      {notice}
    </p>
  ) : null;
}

/** Asks for the code that was emailed. */
export function CodeForm({
  email,
  ticket,
  submitLabel,
  onAgain,
  onBack,
  onDone,
}: {
  email: string;
  ticket: string;
  submitLabel: string;
  /** Sends another code. */
  onAgain: () => Promise<void>;
  onBack: () => void;
  onDone: (account: Account) => void;
}) {
  const [code, setCode] = useState("");
  const [again, setAgain] = useState(false);
  const { saving, error, submit } = useSubmit(async () => onDone(await client.checkEmail(ticket, code)));
  const resend = useSubmit(async () => {
    await onAgain();
    setCode("");
    setAgain(true);
  });

  return (
    <form className="detailsForm" onSubmit={submit}>
      <p className="folderAbout wide">
        We sent a 6-digit code to <strong>{email}</strong>. It can take a minute, and may land in spam.
      </p>
      <label className="wide">
        Code
        <input
          autoFocus
          required
          className="codeInput"
          value={code}
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="\s*[0-9]{6}\s*"
          title="The 6 digits in the email"
          maxLength={12}
          onChange={(event) => setCode(event.target.value)}
        />
      </label>
      {again && !resend.error && (
        <p className="status wide" role="status">
          A new code is on its way. The earlier one no longer works here.
        </p>
      )}
      <FormFoot error={error ?? resend.error}>
        <button type="button" className="button" onClick={onBack}>
          Back
        </button>
        <button className="button primary" disabled={saving}>
          {submitLabel}
        </button>
      </FormFoot>
      <p className="signInSwitch wide">
        Nothing there?{" "}
        <button type="button" className="textButton" disabled={resend.saving} onClick={resend.submit}>
          Send another code
        </button>
      </p>
    </form>
  );
}

/** Making a new account: with Google, or with a password and, where email can be sent, a code. */
export function SignUpForm({
  invitation,
  onDone,
  onCancel,
}: {
  /** Only the person it is for can use it. */
  invitation?: { token: string; email: string };
  onDone: (account: Account) => void;
  onCancel?: () => void;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState(invitation?.email ?? "");
  const [password, setPassword] = useState("");
  const [ticket, setTicket] = useState<string | null>(null);
  const siteKey = useAccount()?.bot_check;
  const [botCheck, setBotCheck] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const send = async () => {
    if (siteKey && !botCheck) throw new Error("Wait for the check below to finish, then try again.");
    try {
      const made = await client.signUp({ name, email, password, invitation: invitation?.token, bot_check: botCheck ?? undefined });
      if (made.email_check) setTicket(made.email_check);
      else onDone(made);
    } finally {
      setTries((count) => count + 1);
    }
  };
  const { saving, error, submit } = useSubmit(send);
  // Under both steps, as sending another code takes another check.
  const check = siteKey && <BotCheck key={tries} siteKey={siteKey} onToken={setBotCheck} />;

  if (ticket) {
    return (
      <>
        <CodeForm email={email} ticket={ticket} submitLabel="Create account" onAgain={send} onBack={() => setTicket(null)} onDone={onDone} />
        {check}
      </>
    );
  }
  return (
    <>
      <GoogleButton invitation={invitation?.token} />
      <form className="detailsForm" onSubmit={submit}>
        <label className="wide">
          Your name
          <input autoFocus required value={name} maxLength={120} autoComplete="name" onChange={(event) => setName(event.target.value)} />
        </label>
        <label className="wide">
          Email
          <input required type="email" value={email} readOnly={Boolean(invitation)} maxLength={254} autoComplete="email" onChange={(event) => setEmail(event.target.value)} />
        </label>
        <PasswordField label="Password" isNew value={password} onChange={setPassword} />
        <FormFoot error={error}>
          {onCancel && (
            <button type="button" className="button" onClick={onCancel}>
              Cancel
            </button>
          )}
          <button className="button primary" disabled={saving}>
            Create account
          </button>
        </FormFoot>
      </form>
      {check}
    </>
  );
}

function SignInForm({
  email: known,
  invitation,
  submitLabel = "Sign in",
  onDone,
}: {
  /** The only address that will do. */
  email?: string;
  invitation?: string;
  submitLabel?: string;
  onDone: (account: Account) => void | Promise<void>;
}) {
  const [email, setEmail] = useState(known ?? "");
  const [password, setPassword] = useState("");
  const { saving, error, submit } = useSubmit(async () => onDone(await client.signIn({ email, password })));
  const account = useAccount();
  const [forgot, setForgot] = useState(false);

  if (forgot) return <ForgotForm email={email} byMail={!!account?.sends_mail} onBack={() => setForgot(false)} />;
  return (
    <>
      <GoogleButton invitation={invitation} />
      <form className="detailsForm" onSubmit={submit}>
        <label className="wide">
          Email
          <input autoFocus={!known} required type="email" value={email} readOnly={Boolean(known)} autoComplete="email" onChange={(event) => setEmail(event.target.value)} />
        </label>
        <PasswordField label="Password" value={password} onChange={setPassword} />
        <FormFoot error={error}>
          <button type="button" className="textButton forgotButton" onClick={() => setForgot(true)}>
            Forgot your password?
          </button>
          <button className="button primary" disabled={saving}>
            {submitLabel}
          </button>
        </FormFoot>
      </form>
    </>
  );
}

/** Shown in place of the app until someone signs in. */
export function SignInPage() {
  const account = useAccount();
  const [creating, setCreating] = useState(false);

  return (
    <div className="signInPage">
      <section className="signInCard" aria-labelledby="sign-in-title">
        <p className="brand">
          <BrandMark /> IntuitRead
        </p>
        <h1 id="sign-in-title">{creating ? "Create an account" : "Sign in"}</h1>
        <Notice />
        {creating ? <SignUpForm onDone={setAccount} /> : <SignInForm onDone={setAccount} />}
        {account?.invited_only ? (
          <p className="signInSwitch">New here? You need an invitation to make an account.</p>
        ) : (
          <p className="signInSwitch">
            {creating ? "Have an account already?" : "New here?"}{" "}
            <button type="button" className="textButton" onClick={() => setCreating(!creating)}>
              {creating ? "Sign in" : "Create an account"}
            </button>
          </p>
        )}
      </section>
      <button type="button" className="textButton quiet signInFeedback" onClick={() => openFeedback("bug")}>
        Trouble signing in? Tell us
      </button>
      <ThemePicker compact />
    </div>
  );
}

function ForgotForm({ email: typed, byMail, onBack }: { email: string; byMail: boolean; onBack: () => void }) {
  const [email, setEmail] = useState(typed);
  const [sent, setSent] = useState(false);
  const { saving, error, submit } = useSubmit(async () => {
    await client.forgotPassword(email);
    setSent(true);
  });
  const back = (
    <button type="button" className="button" onClick={onBack}>
      Back
    </button>
  );
  if (!byMail || sent) {
    return (
      <div className="signInHelp">
        {sent ? (
          <p role="status">
            If <strong>{email}</strong> has an account, a link to set a new password is on its way. It works for two hours.
          </p>
        ) : (
          <p>
            This copy of IntuitRead can’t send email. Whoever runs it can make you a link to set a new password, by running this in its
            folder: <code>docker compose exec backend python -m app.reset_password {email || "you@example.com"}</code>
          </p>
        )}
        <div className="detailsActions">{back}</div>
      </div>
    );
  }
  return (
    <form className="detailsForm" onSubmit={submit}>
      <p className="folderAbout wide">We’ll email you a link to set a new password.</p>
      <label className="wide">
        Email
        <input autoFocus required type="email" value={email} autoComplete="email" onChange={(event) => setEmail(event.target.value)} />
      </label>
      <FormFoot error={error}>
        {back}
        <button className="button primary" disabled={saving}>
          Email me a link
        </button>
      </FormFoot>
    </form>
  );
}

/** Where an invitation leads: into a team, a new account, or both, with the email it was sent to. */
export function JoinPage() {
  const account = useAccount();
  const [invitation, setInvitation] = useState<(Invitation & { token: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const token = window.location.hash.slice(1);
    client.invitation(token).then(
      (found) => setInvitation({ token, ...found }),
      (caught: Error) => setError(caught.message),
    );
  }, []);

  const enter = () => window.location.replace("/");
  const join = async () => {
    if (invitation) await client.joinTeam(invitation.token);
    enter();
  };
  const signedInAs = account?.user?.email;
  const signedIn = !!signedInAs && signedInAs === invitation?.email;
  // Someone who joined earlier and opens the link from their email again.
  const home = !invitation && !!signedInAs;

  return (
    <div className="signInPage">
      <section className="signInCard" aria-labelledby="join-title">
        <p className="brand">
          <BrandMark /> IntuitRead
        </p>
        <h1 id="join-title">{invitation?.team ? `Join ${invitation.team}` : home ? "Invitation" : "Create an account"}</h1>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {invitation?.team && (
          <p className="folderAbout">
            You share folders of papers with this team. Your own library, notes and chats stay private, and you choose which notes the
            team sees.
          </p>
        )}
        {invitation &&
          (invitation.team && signedIn ? (
            <JoinForm onJoin={join} />
          ) : invitation.team && invitation.has_account ? (
            <SignInForm email={invitation.email} invitation={invitation.token} submitLabel="Sign in and join" onDone={join} />
          ) : (
            <SignUpForm invitation={invitation} onDone={enter} />
          ))}
        {home && error && (
          <p className="signInSwitch">
            If you joined already, the team is in <Link href="/">your library</Link>.
          </p>
        )}
        {!invitation?.has_account && !home && (
          <p className="signInSwitch">
            Have an account already? <Link href="/">Sign in</Link>
          </p>
        )}
      </section>
    </div>
  );
}

function JoinForm({ onJoin }: { onJoin: () => Promise<void> }) {
  const { saving, error, submit } = useSubmit(onJoin);
  return (
    <form className="detailsForm" onSubmit={submit}>
      <FormFoot error={error}>
        <button className="button primary" disabled={saving}>
          Join team
        </button>
      </FormFoot>
    </form>
  );
}

/** Sets a new password with the token after the # of a reset link, which no server log gets to see. */
export function ResetPage() {
  const [password, setPassword] = useState("");
  const { saving, error, submit } = useSubmit(async () => {
    await client.resetPassword(window.location.hash.slice(1), password);
    window.location.replace("/");
  });

  return (
    <div className="signInPage">
      <section className="signInCard" aria-labelledby="reset-title">
        <p className="brand">
          <BrandMark /> IntuitRead
        </p>
        <h1 id="reset-title">Set a new password</h1>
        <form className="detailsForm" onSubmit={submit}>
          <PasswordField label="New password" hint="Other browsers are signed out." isNew autoFocus value={password} onChange={setPassword} />
          <FormFoot error={error}>
            <button className="button primary" disabled={saving}>
              Save and sign in
            </button>
          </FormFoot>
        </form>
      </section>
    </div>
  );
}

export function useSubmit(action: () => Promise<unknown>) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.SyntheticEvent) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await action();
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setSaving(false);
    }
  }
  return { saving, error, submit };
}

export function FormFoot({ error, children }: { error: string | null; children: React.ReactNode }) {
  return (
    <>
      {error && (
        <p className="error wide" role="alert">
          {error}
        </p>
      )}
      <div className="detailsActions wide">{children}</div>
    </>
  );
}
