"use client";

import { useEffect, useState } from "react";

import { keySetting, loadAccount, setAccount } from "@/lib/account";
import { client, type AccessKey, type Account, type Person, type Usage } from "@/lib/api";

import { Dialog } from "./dialog";
import { FormFoot, MIN_PASSWORD, useSubmit } from "./sign-in";

const DATE = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

export function AccountDialog({ account, user, onClose }: { account: Account; user: Person; onClose: () => void }) {
  return (
    <Dialog title="Account settings" className="accountDialog" onClose={onClose}>
      <NameForm user={user} />
      <Month />
      <Keys />
      <PasswordForm />
      <Leave account={account} />
    </Dialog>
  );
}

function NameForm({ user }: { user: Person }) {
  const [name, setName] = useState(user.name);
  const [saved, setSaved] = useState(false);
  const { saving, error, submit } = useSubmit(async () => {
    setAccount(await client.renameAccount(name));
    setSaved(true);
  });
  return (
    <section>
      <form className="detailsForm" onSubmit={submit}>
        <label>
          Your name
          <input
            required
            value={name}
            maxLength={120}
            autoComplete="name"
            onChange={(event) => {
              setName(event.target.value);
              setSaved(false);
            }}
          />
        </label>
        <label>
          Email
          <input value={user.email ?? ""} readOnly />
        </label>
        {(name.trim() !== user.name || error) && (
          <FormFoot error={error}>
            <button className="button" disabled={saving || !name.trim()}>
              Save name
            </button>
          </FormFoot>
        )}
        {saved && (
          <p className="status wide" role="status">
            Saved.
          </p>
        )}
      </form>
    </section>
  );
}

/** What is used of the month, where a plan limits it. */
function Month() {
  const [usage, setUsage] = useState<Usage | null>(null);
  useEffect(() => {
    client.usage().then(setUsage, () => undefined);
  }, []);
  if (!usage?.plan || usage.papers_included === null || usage.renews_at === null) return null;
  const renews = new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric", timeZone: "UTC" }).format(new Date(usage.renews_at));
  const share = Math.round((usage.budget_used ?? 0) * 100);
  return (
    <section aria-labelledby="account-month">
      <h3 id="account-month">{usage.plan} plan</h3>
      <p className="folderAbout">
        {usage.people > 1 && `Your team’s plan is shared by ${usage.people} people. `}
        The AI has worked on {usage.papers} of {usage.papers_included} new papers this month, and {share}% of the AI in {usage.people > 1 ? "the" : "your"} plan is used.
        Both start again on {renews}. Reading, notes and citations are not limited.
      </p>
    </section>
  );
}

/** Keys that let Claude use the library through the MCP server. */
function Keys() {
  const [keys, setKeys] = useState<AccessKey[] | null>(null);
  const [made, setMade] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [name, setName] = useState("Claude Desktop");
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    client.accessKeys().then(setKeys, (caught: Error) => setFailed(caught.message));
  }, []);

  const { saving, error, submit } = useSubmit(async () => {
    const { secret, ...key } = await client.makeAccessKey(name);
    setKeys((current) => [key, ...(current ?? [])]);
    setMade(secret);
    setCopied(false);
  });

  async function remove(id: string) {
    try {
      await client.removeAccessKey(id);
      setKeys((current) => current?.filter((key) => key.id !== id) ?? null);
      setMade(null);
      setFailed(null);
    } catch (caught) {
      setFailed((caught as Error).message);
    }
  }

  return (
    <section aria-labelledby="account-keys">
      <h3 id="account-keys">Use from Claude</h3>
      <p className="folderAbout">
        Claude Desktop, Claude Code and other programs open your library with a key. A key can do what you can in the library, but
        can’t change your account.
      </p>
      {keys && keys.length > 0 && (
        <ul className="keyList">
          {keys.map((key) => (
            <li key={key.id}>
              <span>
                <strong>{key.name}</strong> <code>…{key.ending}</code>
                <small>
                  Made {DATE.format(new Date(key.created_at))}.{" "}
                  {key.last_used_at ? `Last used ${DATE.format(new Date(key.last_used_at))}.` : "Not used yet."}
                </small>
              </span>
              <button type="button" className="button small" onClick={() => void remove(key.id)} aria-label={`Remove the key ${key.name}`}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {made ? (
        <div className="newKey" role="status">
          <p>
            Copy this line now, as the key is not shown again. In Claude Desktop, open Settings, Developer, <strong>Edit Config</strong>.
            Put the line inside <code>&quot;intuitread&quot;</code>, after a comma that follows <code>args</code>. Then quit Claude and open it again.
          </p>
          <code className="keyText">{keySetting(made)}</code>
          <button
            type="button"
            className="button small"
            onClick={() => void navigator.clipboard.writeText(keySetting(made)).then(() => setCopied(true), () => undefined)}
          >
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      ) : (
        <form className="keyForm" onSubmit={submit}>
          <label>
            <span className="visuallyHidden">What the key is for</span>
            <input required value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
          </label>
          <button className="button" disabled={saving}>
            Make a key
          </button>
        </form>
      )}
      {(error ?? failed) && (
        <p className="error" role="alert">
          {error ?? failed}
        </p>
      )}
    </section>
  );
}

function PasswordForm() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [done, setDone] = useState(false);
  const { saving, error, submit } = useSubmit(async () => {
    await client.changePassword(current, next);
    setCurrent("");
    setNext("");
    setDone(true);
  });
  return (
    <details>
      <summary>Change password</summary>
      <form className="detailsForm" onSubmit={submit}>
        <label>
          Current password
          <input required type="password" value={current} maxLength={200} autoComplete="current-password" onChange={(event) => setCurrent(event.target.value)} />
        </label>
        <label>
          New password
          <input
            required
            type="password"
            value={next}
            minLength={MIN_PASSWORD}
            maxLength={200}
            autoComplete="new-password"
            onChange={(event) => setNext(event.target.value)}
          />
        </label>
        {done && (
          <p className="status wide" role="status">
            Changed. Other browsers are signed out.
          </p>
        )}
        <FormFoot error={error}>
          <button className="button" disabled={saving}>
            Change password
          </button>
        </FormFoot>
      </form>
    </details>
  );
}

/** Going back to no account on one's own computer, or deleting an account with all that is in it. */
function Leave({ account }: { account: Account }) {
  const [password, setPassword] = useState("");
  const { saving, error, submit } = useSubmit(async () => {
    await (account.can_turn_off ? client.turnAccountOff(password) : client.deleteAccount(password));
    await loadAccount();
  });
  if (!account.can_turn_off && account.owner) return null;
  return (
    <details>
      <summary>{account.can_turn_off ? "Stop using an account" : "Delete account"}</summary>
      <p className="folderAbout">
        {account.can_turn_off
          ? "Your library stays on this computer, and IntuitRead opens without signing in, as before. Keys for Claude stop working and are no longer needed."
          : "This deletes your papers, notes, highlights, chats, maps and reviews. It can’t be undone."}
      </p>
      <form className="detailsForm" onSubmit={submit}>
        <label className="wide">
          Your password
          <input required type="password" value={password} maxLength={200} autoComplete="current-password" onChange={(event) => setPassword(event.target.value)} />
        </label>
        <FormFoot error={error}>
          <button className={account.can_turn_off ? "button" : "button danger"} disabled={saving}>
            {account.can_turn_off ? "Stop using an account" : "Delete my account and library"}
          </button>
        </FormFoot>
      </form>
    </details>
  );
}
