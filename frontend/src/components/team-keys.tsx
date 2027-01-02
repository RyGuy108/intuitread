"use client";

import { useCallback, useEffect, useState } from "react";

import { client, type TeamKey, type TeamKeys } from "@/lib/api";

import { ConfirmButton } from "./inline-controls";
import { useSubmit } from "./sign-in";

const MAKERS = {
  anthropic: { name: "Anthropic", where: "platform.claude.com" },
  openai: { name: "OpenAI", where: "platform.openai.com" },
};

/** The API keys that go on for a team once its plan is used up. Shown to its owners. */
export function TeamKeysSection({ teamId }: { teamId: string }) {
  const [found, setFound] = useState<TeamKeys | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      client.teamKeys(teamId).then(
        (keys) => setFound(keys),
        (caught: Error) => setError(caught.message),
      ),
    [teamId],
  );
  useEffect(() => void load(), [load]);

  if (error && !found) {
    return (
      <p className="error" role="alert">
        {error}
      </p>
    );
  }
  // Someone's own computer has its keys under AI model.
  if (!found?.provider || (found.available !== "yes" && !found.keys.length)) return null;
  const maker = MAKERS[found.provider];
  const remove = async (key: TeamKey) => {
    setError(null);
    try {
      await client.removeTeamKey(teamId, key.id);
      await load();
    } catch (caught) {
      setError((caught as Error).message);
    }
  };
  return (
    <section aria-labelledby="team-keys">
      <h3 id="team-keys">API keys</h3>
      <p className="folderAbout">
        {found.available === "yes"
          ? "When the plan’s credits run out, these pay for everyone in the team, from the top down. When one is out of credit, the next takes over by itself."
          : "These pay only while the team is on Team Plus or Team Pro."}
      </p>
      {found.keys.length > 0 && (
        <ul className="keyList">
          {found.keys.map((key) => (
            <li key={key.id}>
              <span>
                <strong>{key.name}</strong>
                <small>
                  Added by {key.added_by}, ${key.spent_this_month.toFixed(2)} this month
                </small>
                {key.problem && <small className="keyProblem">Last time it was tried: {key.problem}.</small>}
              </span>
              <ConfirmButton label="Remove" question={`Remove ${key.name}?`} confirmLabel="Remove" onConfirm={() => void remove(key)} />
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {found.available === "yes" && <AddKey teamId={teamId} onAdded={setFound} />}
      {found.available === "yes" && (
        <p className="folderAbout">
          Make a key for {maker.name} at{" "}
          <a href={`https://${maker.where}`} target="_blank" rel="noreferrer">
            {maker.where}
          </a>
          , which bills your account there. It is saved encrypted, and nobody can read it back. It is removed if you leave the team.
        </p>
      )}
    </section>
  );
}

function AddKey({ teamId, onAdded }: { teamId: string; onAdded: (keys: TeamKeys) => void }) {
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const { saving, error, submit } = useSubmit(async () => {
    onAdded(await client.addTeamKey(teamId, name, key));
    setName("");
    setKey("");
  });
  return (
    <>
      <form className="keyForm teamKeyForm" onSubmit={submit}>
        <label>
          <span className="visuallyHidden">Name of the key</span>
          <input required value={name} maxLength={60} placeholder="Name, such as Lab account" onChange={(event) => setName(event.target.value)} />
        </label>
        <label>
          <span className="visuallyHidden">API key</span>
          <input required type="password" autoComplete="off" value={key} minLength={8} maxLength={1000} placeholder="Paste the key" onChange={(event) => setKey(event.target.value)} />
        </label>
        <button className="button" disabled={saving || !name.trim() || !key.trim()}>
          {saving ? "Checking…" : "Add"}
        </button>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
