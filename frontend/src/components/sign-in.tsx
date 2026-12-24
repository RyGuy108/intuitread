"use client";

import { useState } from "react";

import { setAccount } from "@/lib/account";
import { client, type Account } from "@/lib/api";

import { ThemePicker } from "./theme-picker";

export const MIN_PASSWORD = 10;

/** The fields of a new account, and making it. */
export function SignUpForm({ button = "Create account", onDone, onCancel }: { button?: string; onDone: (account: Account) => void; onCancel?: () => void }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const { saving, error, submit } = useSubmit(async () => onDone(await client.signUp({ name, email, password })));

  return (
    <form className="detailsForm" onSubmit={submit}>
      <label className="wide">
        Your name
        <input autoFocus required value={name} maxLength={120} autoComplete="name" onChange={(event) => setName(event.target.value)} />
      </label>
      <label className="wide">
        Email
        <input required type="email" value={email} maxLength={254} autoComplete="email" onChange={(event) => setEmail(event.target.value)} />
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
          {button}
        </button>
      </FormFoot>
    </form>
  );
}

function SignInForm({ onDone }: { onDone: (account: Account) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const { saving, error, submit } = useSubmit(async () => onDone(await client.signIn({ email, password })));

  return (
    <form className="detailsForm" onSubmit={submit}>
      <label className="wide">
        Email
        <input autoFocus required type="email" value={email} autoComplete="email" onChange={(event) => setEmail(event.target.value)} />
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
          Sign in
        </button>
      </FormFoot>
    </form>
  );
}

/** Shown in place of the app until someone signs in. */
export function SignInPage() {
  const [creating, setCreating] = useState(false);

  return (
    <div className="signInPage">
      <section className="signInCard" aria-labelledby="sign-in-title">
        <p className="brand">IntuitRead</p>
        <h1 id="sign-in-title">{creating ? "Create an account" : "Sign in"}</h1>
        {creating ? <SignUpForm onDone={setAccount} /> : <SignInForm onDone={setAccount} />}
        <p className="signInSwitch">
          {creating ? "Have an account already?" : "New here?"}{" "}
          <button type="button" className="textButton" onClick={() => setCreating(!creating)}>
            {creating ? "Sign in" : "Create an account"}
          </button>
        </p>
        {!creating && (
          <details className="signInHelp">
            <summary>Forgot your password?</summary>
            <p>
              Whoever runs this copy of IntuitRead can make you a link to set a new one. In its folder, they run{" "}
              <code>docker compose exec backend python -m app.reset_password you@example.com</code>
            </p>
          </details>
        )}
      </section>
      <ThemePicker compact />
    </div>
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
