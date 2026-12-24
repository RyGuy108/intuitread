"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { setAccount, useAccount } from "@/lib/account";
import { client, type Account, type Invitation } from "@/lib/api";

import { ThemePicker } from "./theme-picker";

export const MIN_PASSWORD = 10;

/** The fields of a new account, and making it. */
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
  const { saving, error, submit } = useSubmit(async () => onDone(await client.signUp({ name, email, password, invitation: invitation?.token })));

  return (
    <form className="detailsForm" onSubmit={submit}>
      <label className="wide">
        Your name
        <input autoFocus required value={name} maxLength={120} autoComplete="name" onChange={(event) => setName(event.target.value)} />
      </label>
      <label className="wide">
        Email
        <input required type="email" value={email} readOnly={Boolean(invitation)} maxLength={254} autoComplete="email" onChange={(event) => setEmail(event.target.value)} />
      </label>
      <label className="wide">
        Password
        <input
          required
          type="password"
          value={password}
          minLength={MIN_PASSWORD}
          maxLength={200}
          autoComplete="new-password"
          onChange={(event) => setPassword(event.target.value)}
        />
        <small>At least {MIN_PASSWORD} characters.</small>
      </label>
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
  );
}

function SignInForm({
  email: known,
  submitLabel = "Sign in",
  onDone,
}: {
  /** The only address that will do. */
  email?: string;
  submitLabel?: string;
  onDone: (account: Account) => void | Promise<void>;
}) {
  const [email, setEmail] = useState(known ?? "");
  const [password, setPassword] = useState("");
  const { saving, error, submit } = useSubmit(async () => onDone(await client.signIn({ email, password })));

  return (
    <form className="detailsForm" onSubmit={submit}>
      <label className="wide">
        Email
        <input autoFocus={!known} required type="email" value={email} readOnly={Boolean(known)} autoComplete="email" onChange={(event) => setEmail(event.target.value)} />
      </label>
      <label className="wide">
        Password
        <input
          required
          type="password"
          value={password}
          maxLength={200}
          autoComplete="current-password"
          onChange={(event) => setPassword(event.target.value)}
        />
      </label>
      <FormFoot error={error}>
        <button className="button primary" disabled={saving}>
          {submitLabel}
        </button>
      </FormFoot>
    </form>
  );
}

/** Shown in place of the app until someone signs in. */
export function SignInPage() {
  const account = useAccount();
  const [creating, setCreating] = useState(false);

  return (
    <div className="signInPage">
      <section className="signInCard" aria-labelledby="sign-in-title">
        <p className="brand">IntuitRead</p>
        <h1 id="sign-in-title">{creating ? "Create an account" : "Sign in"}</h1>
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
        {!creating && (
          <details className="signInHelp">
            <summary>Forgot your password?</summary>
            {account?.sends_mail ? <ForgotForm /> : <p>
              Whoever runs this copy of IntuitRead can make you a link to set a new one. In its folder, they run{" "}
              <code>docker compose exec backend python -m app.reset_password you@example.com</code>
            </p>}
          </details>
        )}
      </section>
      <ThemePicker compact />
    </div>
  );
}

function ForgotForm() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const { saving, error, submit } = useSubmit(async () => {
    await client.forgotPassword(email);
    setSent(true);
  });
  if (sent) return <p role="status">If {email} has an account, a link to set a new password is on its way.</p>;
  return (
    <form className="detailsForm" onSubmit={submit}>
      <label className="wide">
        Your email
        <input required type="email" value={email} autoComplete="email" onChange={(event) => setEmail(event.target.value)} />
      </label>
      <FormFoot error={error}>
        <button className="button" disabled={saving}>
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

  return (
    <div className="signInPage">
      <section className="signInCard" aria-labelledby="join-title">
        <p className="brand">IntuitRead</p>
        <h1 id="join-title">{invitation?.team ? `Join ${invitation.team}` : "Create an account"}</h1>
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
            <SignInForm email={invitation.email} submitLabel="Sign in and join" onDone={join} />
          ) : (
            <SignUpForm invitation={invitation} onDone={enter} />
          ))}
        {!invitation?.has_account && (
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
        <p className="brand">IntuitRead</p>
        <h1 id="reset-title">Set a new password</h1>
        <form className="detailsForm" onSubmit={submit}>
          <label className="wide">
            New password
            <input
              autoFocus
              required
              type="password"
              value={password}
              minLength={MIN_PASSWORD}
              maxLength={200}
              autoComplete="new-password"
              onChange={(event) => setPassword(event.target.value)}
            />
            <small>At least {MIN_PASSWORD} characters. Other browsers are signed out.</small>
          </label>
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

  async function submit(event: React.FormEvent) {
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
