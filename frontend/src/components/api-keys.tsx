"use client";

import type { Hosted } from "@/lib/api";
import { keptKeys, type KeyEdits, NEW_KEY, severalKeys, withoutKey } from "@/lib/model-choice";

/** The API keys of Claude or ChatGPT: whose they are, which one pays, and what happens when it is empty. */
export function ApiKeys({
  hosted,
  edits,
  spent,
  link,
  where,
  onChange,
}: {
  hosted: Hosted;
  edits: KeyEdits;
  /** Dollars each paid this month, by its id. */
  spent: Record<string, number>;
  link?: string;
  where?: string;
  onChange: (edits: KeyEdits) => void;
}) {
  const { adding } = edits;
  const kept = keptKeys(hosted, edits);
  const several = severalKeys(hosted, edits);
  const maker = hosted.provider === "anthropic" ? "Anthropic" : "OpenAI";
  const pays = (id: string, name: string) => (
    <input
      type="radio"
      name={`pays-${hosted.provider}`}
      aria-label={`${name || "The new key"} pays`}
      checked={edits.paying === id}
      onChange={() => onChange({ ...edits, paying: id })}
    />
  );
  return (
    <div className="wide apiKeys">
      <h3>{several ? "API keys" : "API key"}</h3>
      {several && <p className="hint">The selected key pays.</p>}
      {kept.length > 0 && (
        <ul>
          {kept.map((key) => (
            <li key={key.id}>
              {several && pays(key.id, edits.names[key.id])}
              {key.env ? (
                <span className="keyName">{key.name}</span>
              ) : (
                <input
                  aria-label={`Name of the key ${key.name}`}
                  value={edits.names[key.id]}
                  maxLength={60}
                  onChange={(event) => onChange({ ...edits, names: { ...edits.names, [key.id]: event.target.value } })}
                />
              )}
              <span className="keySpent">{key.id in spent && `$${spent[key.id].toFixed(2)} this month`}</span>
              {!key.env && (
                <button
                  type="button"
                  className="textButton"
                  aria-label={`Remove the key ${key.name}`}
                  onClick={() => onChange(withoutKey(hosted, edits, key.id))}
                >
                  Remove
                </button>
              )}
              {key.problem && <small className="keyProblem">Last time it was tried: {key.problem}.</small>}
            </li>
          ))}
        </ul>
      )}
      {adding ? (
        <div className="newApiKey">
          {several && pays(NEW_KEY, adding.name)}
          {(several || adding.name) && (
            <input
              aria-label="Whose key it is"
              value={adding.name}
              maxLength={60}
              placeholder="Name, such as Ada"
              onChange={(event) => onChange({ ...edits, adding: { ...adding, name: event.target.value } })}
            />
          )}
          <input
            type="password"
            autoComplete="off"
            aria-label="API key"
            value={adding.key}
            maxLength={1000}
            placeholder="Paste the key"
            onChange={(event) => onChange({ ...edits, adding: { ...adding, key: event.target.value } })}
          />
          {kept.length > 0 && (
            <button type="button" className="textButton" onClick={() => onChange(withoutKey(hosted, edits, NEW_KEY))}>
              Cancel
            </button>
          )}
        </div>
      ) : (
        <button type="button" className="textButton" onClick={() => onChange({ ...edits, adding: { name: "", key: "" } })}>
          Add another key
        </button>
      )}
      {several && (
        <label className="checkLine">
          <input type="checkbox" checked={edits.useOthers} onChange={(event) => onChange({ ...edits, useOthers: event.target.checked })} />
          <span>
            When a key runs out of credit, go on with the next one
            <small>Your question is sent again by itself. The first one after a switch costs a little more, as the paper is loaded again.</small>
          </span>
        </label>
      )}
      <small>
        Get a key at{" "}
        <a href={link} target="_blank" rel="noreferrer">
          {where}
        </a>
        . Keys are kept on this computer and sent only to {maker}, which bills the account each one belongs to.
        {several && ` To use someone else's account, ask them to invite you to their ${maker} organization and make a key of your own there.`}
      </small>
    </div>
  );
}
