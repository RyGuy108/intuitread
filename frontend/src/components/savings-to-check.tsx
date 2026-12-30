"use client";

import { useState } from "react";

import { client, type ModelSettings, type Saving } from "@/lib/api";

/** Only changes the AI summary, which the app does not show for now. */
const UNSEEN = new Set(["low-effort"]);

/**
 * The ways to spend less on AI that are ready, each with a switch, what to try in the app,
 * and what would show that it makes answers worse. A switch works from the next request on.
 */
export function SavingsToCheck({ savings, onChanged }: { savings: Saving[]; onChanged: (settings: ModelSettings) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const on = savings.filter((saving) => saving.on).map((saving) => saving.id);
  const shown = savings.filter((saving) => !UNSEEN.has(saving.id));
  const shownOn = shown.filter((saving) => saving.on).length;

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
        Cost savings to check <span className="hint">{shownOn ? `${shownOn} of ${shown.length} on` : "all off"}</span>
      </summary>
      <p className="hint">
        Each one might change the AI&apos;s answers. Most make it cheaper; 28 and 36 make answers clearer. Those
        that held up in testing are on already. Switch one, try what it says, and compare. Switches work right away, for every paper.
      </p>
      <ul>
        {shown.map((saving) => (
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
      {shownOn > 0 && (
        <button type="button" className="button small" disabled={busy} onClick={() => void choose(on.filter((id) => UNSEEN.has(id)))}>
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
