"use client";

import { useState } from "react";

import { client, type ModelSettings, type Saving } from "@/lib/api";

/**
 * The ways to spend less on AI that are ready, each with a switch, what to try in the app,
 * and what would show that it makes answers worse. A switch works from the next request on.
 */
export function SavingsToCheck({ savings, onChanged }: { savings: Saving[]; onChanged: (settings: ModelSettings) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const on = savings.filter((saving) => saving.on).map((saving) => saving.id);

  async function choose(ids: string[]) {
    setBusy(true);
    setError(null);
    try {
      onChanged(await client.chooseSavings(ids));
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="savings">
      <summary>
        Cost savings to check <span className="hint">{on.length ? `${on.length} of ${savings.length} on` : "all off"}</span>
      </summary>
      <p className="hint">
        Each one might change the AI&apos;s answers. All but the last two make it cheaper; those make answers clearer. Those
        that held up in testing are on already. Switch one, try what it says, and compare. Switches work right away, for every paper.
      </p>
      <ul>
        {savings.map((saving) => (
          <li key={saving.id}>
            <label>
              <input
                type="checkbox"
                role="switch"
                checked={saving.on}
                disabled={busy}
                onChange={() => void choose(saving.on ? on.filter((id) => id !== saving.id) : [...on, saving.id])}
              />
              <span>
                <strong>
                  {saving.number}. {saving.title}
                </strong>
                <small>{saving.change}</small>
              </span>
            </label>
            <dl>
              <dt>Try</dt>
              <dd>{saving.try_it}</dd>
              <dt>Watch for</dt>
              <dd>{saving.watch_for}</dd>
            </dl>
          </li>
        ))}
      </ul>
      {on.length > 0 && (
        <button type="button" className="button small" disabled={busy} onClick={() => void choose([])}>
          Turn all off
        </button>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </details>
  );
}
