"use client";

import { useEffect, useState } from "react";

import { client, type Connection } from "@/lib/api";

import { Dialog } from "./dialog";

const NAMES = { obsidian: "Obsidian", notion: "Notion" };
const TIME = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const count = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** Connect Obsidian or Notion once; the notes on papers and the notebooks are then kept up to date there. */
export function ConnectionsDialog({
  connections,
  onChanged,
  onClose,
}: {
  connections: Connection[];
  onChanged: (connections: Connection[]) => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState<Connection["app"] | null>(null);
  const [error, setError] = useState<{ app: Connection["app"]; message: string } | null>(null);
  const syncing = connections.some((each) => each.syncing);

  useEffect(() => {
    client.connections().then(onChanged, () => {});
  }, [onChanged]);
  useEffect(() => {
    if (!syncing) return;
    const timer = setInterval(() => client.connections().then(onChanged, () => {}), 1000);
    return () => clearInterval(timer);
  }, [syncing, onChanged]);

  async function run(app: Connection["app"], work: () => Promise<Connection[]>) {
    setBusy(app);
    setError(null);
    try {
      onChanged(await work());
    } catch (caught) {
      setError({ app, message: (caught as Error).message });
    } finally {
      setBusy(null);
    }
  }

  return (
    <Dialog title="Obsidian and Notion" className="connectDialog" onClose={onClose}>
      <p className="folderAbout">
        Connect once, and your summaries, highlights, margin notes and notebooks stay up to date there. What you write there stays yours: it is
        never overwritten, and isn’t copied back to IntuitRead.
      </p>
      {connections
        .filter((each) => each.available)
        .map((each) => {
          const act = (work: () => Promise<Connection[]>) => void run(each.app, work);
          return (
            <section key={each.app} aria-label={NAMES[each.app]}>
              <div className="connectHead">
                <h3>{NAMES[each.app]}</h3>
                {each.connected && <span>Connected to {each.name}</span>}
              </div>
              {each.connected && <Connected connection={each} busy={busy !== null} act={act} />}
              {(!each.connected || (each.app === "notion" && each.problem)) &&
                (each.app === "obsidian" ? (
                  <ObsidianForm connection={each} busy={busy !== null} act={act} />
                ) : (
                  <NotionForm busy={busy !== null} connecting={busy === "notion"} act={act} />
                ))}
              {error?.app === each.app && (
                <p className="error" role="alert">
                  {error.message}
                </p>
              )}
            </section>
          );
        })}
    </Dialog>
  );
}

type Act = (work: () => Promise<Connection[]>) => void;

function Connected({ connection, busy, act }: { connection: Connection; busy: boolean; act: Act }) {
  const { app, notes, left, gone, problem, synced_at, syncing, url } = connection;
  const name = NAMES[app];
  return (
    <>
      <p role="status">
        {syncing
          ? `Updating your notes${notes ? `: ${count(notes, "note")} so far` : ""}…`
          : notes
            ? `${count(notes, "note")} there${synced_at ? `, last checked ${TIME.format(new Date(synced_at))}` : ""}.`
            : "A paper appears there once you highlight or write something on it, and a notebook once it has a title."}
      </p>
      {problem && !syncing && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
      {left > 0 && (
        <p className="hint">
          {count(left, "change")} from IntuitRead {left === 1 ? "was" : "were"} left out, because you had edited the same part in {name}.
        </p>
      )}
      {gone > 0 && (
        <p className="hint">
          You deleted {count(gone, "note")} in {name}, so {gone === 1 ? "it isn’t" : "they aren’t"} updated any more.{" "}
          <button className="textButton" disabled={busy || syncing} onClick={() => act(() => client.bringBackNotes(app))}>
            Bring back
          </button>
        </p>
      )}
      <div className="connectRow">
        {url && (
          <a className="button small" href={url} target="_blank" rel="noreferrer">
            Open in Notion
          </a>
        )}
        <button className="button small" disabled={busy || syncing} onClick={() => act(() => client.syncConnections())}>
          Update now
        </button>
        <button className="button small" disabled={busy} title={`Your notes stay in ${name}`} onClick={() => act(() => client.disconnect(app))}>
          Disconnect
        </button>
      </div>
    </>
  );
}

function ObsidianForm({ connection, busy, act }: { connection: Connection; busy: boolean; act: Act }) {
  const [folder, setFolder] = useState("");
  const { vaults, any_folder } = connection;
  return (
    <>
      {vaults.length > 0 ? (
        <>
          <p>Choose your vault. Notes go into a folder named IntuitRead in it, and you can move them.</p>
          <ul className="connectVaults">
            {vaults.map((vault) => (
              <li key={vault.path}>
                <div>
                  {vault.name}
                  {any_folder && <small title={vault.path}>{vault.path}</small>}
                </div>
                <button className="button small" disabled={busy} aria-label={`Connect ${vault.name}`} onClick={() => act(() => client.connectObsidian(vault.path))}>
                  Connect
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        !any_folder && (
          <p>
            In Docker, IntuitRead only reaches folders you give it. Put the folder of your vault in the file <code>.env</code> after{" "}
            <code>OBSIDIAN_VAULT=</code>, run <code>docker compose up</code> again, then come back here.
          </p>
        )
      )}
      {any_folder && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            act(() => client.connectObsidian(folder));
          }}
        >
          <p className="hint">{vaults.length ? "Another vault:" : "No vault was found on this computer. Paste the folder of yours:"}</p>
          <div className="connectRow">
            <input
              value={folder}
              onChange={(event) => setFolder(event.target.value)}
              aria-label="Folder of the vault"
              placeholder="/Users/you/Documents/My vault"
              spellCheck={false}
              maxLength={2000}
            />
            <button className="button" disabled={busy || !folder.trim()}>
              Connect
            </button>
          </div>
        </form>
      )}
    </>
  );
}

function NotionForm({ busy, connecting, act }: { busy: boolean; connecting: boolean; act: Act }) {
  const [token, setToken] = useState("");
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        act(() => client.connectNotion(token));
      }}
    >
      <p>
        In Notion, open{" "}
        <a href="https://www.notion.so/developers/tokens" target="_blank" rel="noreferrer">
          Personal access tokens
        </a>
        , make a new token with the Notion API capability, and paste it here. Your notes go on a private page named IntuitRead.
      </p>
      <div className="connectRow">
        <input
          type="password"
          autoComplete="off"
          value={token}
          onChange={(event) => setToken(event.target.value)}
          aria-label="Notion token"
          placeholder="ntn_…"
          maxLength={500}
        />
        <button className="button" disabled={busy || token.trim().length < 8}>
          {connecting ? "Connecting…" : "Connect"}
        </button>
      </div>
      <p className="hint">The token is kept on the computer IntuitRead runs on, and is sent only to Notion.</p>
    </form>
  );
}
