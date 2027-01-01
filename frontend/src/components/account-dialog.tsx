"use client";

import { useEffect, useState } from "react";

import { keySetting, loadAccount, setAccount } from "@/lib/account";
import { client, type AccessKey, type Account, type OpenBrowser, type Person } from "@/lib/api";

import { Dialog } from "./dialog";
import { CodeForm, FormFoot, PasswordField, useSubmit } from "./sign-in";

const DATE = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

export function AccountDialog({ account, user, onClose }: { account: Account; user: Person; onClose: () => void }) {
  return (
    <Dialog title="Account settings" className="accountDialog" onClose={onClose}>
      {account.notice && (
        <p className="status" role="status">
          {account.notice}
        </p>
      )}
      <NameForm user={user} />
      <WaysToSignIn account={account} user={user} />
      <Keys />
      {account.can_turn_off && <Leave user={user} keeps />}
      {account.can_turn_off || !account.owner ? (
        <Leave user={user} onlyOne={account.can_turn_off} />
      ) : (
        <details>
          <summary>Delete account</summary>
          <p className="folderAbout">You set up this IntuitRead and other people have accounts on it, so yours can’t be deleted while they do.</p>
        </details>
      )}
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
        <label className="wide">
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

/** The ways to sign in: a password, Google, and the browsers that are signed in now. */
function WaysToSignIn({ account, user }: { account: Account; user: Person }) {
  return (
    <section aria-labelledby="account-ways">
      <h3 id="account-ways">Signing in</h3>
      <ul className="keyList">
        <Way title="Email" about={user.email ?? ""} action="Change">
          {(close) => <EmailForm user={user} onClose={close} />}
        </Way>
        <Way title="Password" about={user.has_password ? "Set" : "None yet"} action={user.has_password ? "Change" : "Set one"}>
          {(close) => <PasswordForm user={user} onClose={close} />}
        </Way>
        {(account.google || user.google) && <GoogleWay user={user} />}
      </ul>
      <Browsers />
    </section>
  );
}

/** One way to sign in, with a form that opens under it. */
function Way({ title, about, action, children }: { title: string; about: string; action: string; children: (close: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="signInWay">
      <span>
        <strong>{title}</strong>
        <small>{about}</small>
      </span>
      {!open && (
        <button type="button" className="button small" aria-label={`${action} (${title})`} onClick={() => setOpen(true)}>
          {action}
        </button>
      )}
      {open && children(() => setOpen(false))}
    </li>
  );
}

function CancelButton({ onClose }: { onClose: () => void }) {
  return (
    <button type="button" className="button" onClick={onClose}>
      Cancel
    </button>
  );
}

function EmailForm({ user, onClose }: { user: Person; onClose: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [ticket, setTicket] = useState<string | null>(null);
  const done = (next: Account) => {
    setAccount(next);
    onClose();
  };
  const send = async () => {
    const next = await client.changeEmail(email, password);
    if (next.email_check) setTicket(next.email_check);
    else done(next);
  };
  const { saving, error, submit } = useSubmit(send);
  if (ticket) return <CodeForm email={email} ticket={ticket} submitLabel="Change email" onAgain={send} onBack={() => setTicket(null)} onDone={done} />;
  return (
    <form className="detailsForm" onSubmit={submit}>
      <label className="wide">
        New email
        <input autoFocus required type="email" value={email} maxLength={254} autoComplete="email" onChange={(event) => setEmail(event.target.value)} />
      </label>
      {user.has_password && <PasswordField label="Your password" value={password} onChange={setPassword} />}
      <FormFoot error={error}>
        <CancelButton onClose={onClose} />
        <button className="button primary" disabled={saving}>
          Change email
        </button>
      </FormFoot>
    </form>
  );
}

function PasswordForm({ user, onClose }: { user: Person; onClose: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const { saving, error, submit } = useSubmit(async () => {
    await client.changePassword(current, next);
    await loadAccount();
    onClose();
  });
  return (
    <form className="detailsForm" onSubmit={submit}>
      {user.has_password && <PasswordField label="Current password" autoFocus value={current} onChange={setCurrent} />}
      <PasswordField label="New password" hint="Other browsers are signed out." isNew autoFocus={!user.has_password} value={next} onChange={setNext} />
      <FormFoot error={error}>
        <CancelButton onClose={onClose} />
        <button className="button primary" disabled={saving}>
          {user.has_password ? "Change password" : "Set password"}
        </button>
      </FormFoot>
    </form>
  );
}

function GoogleWay({ user }: { user: Person }) {
  return user.google ? (
    <Way title="Google" about={user.google} action="Disconnect">
      {(close) => <DisconnectGoogle onClose={close} />}
    </Way>
  ) : (
    <Way title="Google" about="Not connected" action="Connect">
      {(close) => <ConnectGoogle onClose={close} />}
    </Way>
  );
}

function ConnectGoogle({ onClose }: { onClose: () => void }) {
  const [password, setPassword] = useState("");
  const { saving, error, submit } = useSubmit(async () => window.location.assign((await client.connectGoogle(password)).url));
  return (
    <form className="detailsForm" onSubmit={submit}>
      <PasswordField label="Your password" autoFocus value={password} onChange={setPassword} />
      <FormFoot error={error}>
        <CancelButton onClose={onClose} />
        <button className="button primary" disabled={saving}>
          Go to Google
        </button>
      </FormFoot>
    </form>
  );
}

function DisconnectGoogle({ onClose }: { onClose: () => void }) {
  const { saving, error, submit } = useSubmit(async () => {
    setAccount(await client.disconnectGoogle());
    onClose();
  });
  return (
    <form className="detailsForm" onSubmit={submit}>
      <p className="folderAbout wide">From then on you sign in with your email and password only.</p>
      <FormFoot error={error}>
        <CancelButton onClose={onClose} />
        <button className="button primary" disabled={saving}>
          Disconnect
        </button>
      </FormFoot>
    </form>
  );
}

/** Where someone is signed in. */
function Browsers() {
  const [browsers, setBrowsers] = useState<OpenBrowser[]>([]);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    client.browsers().then(setBrowsers, () => undefined);
  }, []);
  const { saving, error, submit } = useSubmit(async () => {
    await client.signOutOthers();
    setBrowsers(await client.browsers());
  });
  if (browsers.length < 2) return null;
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Signed in on {browsers.length} browsers</summary>
      <ul className="keyList">
        {browsers.map((browser, index) => (
          <li key={index}>
            <span>
              <strong>{browser.name}</strong>
              <small>{browser.this_one ? "This browser" : `Last used ${DATE.format(new Date(browser.last_used))}`}</small>
            </span>
          </li>
        ))}
      </ul>
      <form onSubmit={submit}>
        <FormFoot error={error}>
          <button className="button" disabled={saving}>
            Sign out everywhere else
          </button>
        </FormFoot>
      </form>
    </details>
  );
}

/** Going back to no account on one's own computer (`keeps`), or deleting an account with all that is in it. */
function Leave({ user, keeps = false, onlyOne = false }: { user: Person; keeps?: boolean; onlyOne?: boolean }) {
  const [password, setPassword] = useState("");
  const { saving, error, submit } = useSubmit(async () => {
    await (keeps ? client.turnAccountOff(password) : client.deleteAccount(password));
    // What was opened here is gone: the app starts again.
    if (onlyOne) window.location.replace("/");
    else await loadAccount();
  });
  return (
    <details>
      <summary>{keeps ? "Stop using an account" : "Delete account"}</summary>
      <p className="folderAbout">
        {keeps
          ? "Your library stays on this computer, and IntuitRead opens without signing in, as before. Keys for Claude stop working and are no longer needed."
          : `This deletes your account with your papers, notes, highlights, notebooks, chats and reviews. ${onlyOne ? "IntuitRead then opens here without an account, with an empty library." : "Teams you chose to leave your shared notes with keep a copy without your name."} It can’t be undone.`}
      </p>
      <form className="detailsForm" onSubmit={submit}>
        {user.has_password && <PasswordField label="Your password" value={password} onChange={setPassword} />}
        <FormFoot error={error}>
          <button className={keeps ? "button" : "button danger"} disabled={saving}>
            {keeps ? "Stop using an account" : "Delete my account and library"}
          </button>
        </FormFoot>
      </form>
    </details>
  );
}
