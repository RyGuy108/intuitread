"use client";

import { useState } from "react";

import { client, type ListMessage, type Proposal } from "@/lib/api";
import { partsOf, ticked } from "@/lib/changes";

/**
 * How a folder could be organized, each change with a box to tick. Nothing changes before the reader
 * presses Apply, and then only what is ticked.
 */
export function ProposedChanges({
  messageId,
  proposal,
  onSettled,
}: {
  messageId: string;
  proposal: Proposal;
  /** The message as it is once they were applied or turned down. */
  onSettled: (message: ListMessage) => void;
}) {
  const { steps } = proposal;
  const all = steps.flatMap(partsOf);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(all));
  const [again, setAgain] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = !proposal.dismissed || again;
  const tick = (parts: string[], on: boolean) => setChosen((now) => ticked(steps, now, parts, on));

  async function settle(made: Promise<ListMessage>) {
    setBusy(true);
    setError(null);
    try {
      onSettled(await made);
      setAgain(false);
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="changesMade" aria-label="Proposed changes">
      <div className="changesHead">
        <h3>{open ? "Proposed changes" : "Not applied"}</h3>
        {!open && (
          <button type="button" className="textButton" onClick={() => setAgain(true)}>
            Show again
          </button>
        )}
      </div>
      {open && (
        <>
          <p className="hint">Nothing changes until you apply it.</p>
          <ul className="changesDone">
            {steps.map((step) => {
              const parts = partsOf(step);
              const on = parts.filter((part) => chosen.has(part)).length;
              return (
                <li key={step.id}>
                  <label className="changeTick">
                    <input
                      type="checkbox"
                      checked={on === parts.length}
                      ref={(box) => {
                        if (box) box.indeterminate = on > 0 && on < parts.length;
                      }}
                      disabled={busy}
                      onChange={(event) => tick(parts, event.target.checked)}
                    />
                    <span>{step.text}</span>
                  </label>
                  {step.items.length > 0 && (
                    <ul>
                      {step.items.map((item) => (
                        <li key={item.id}>
                          <label className="changeTick">
                            <input
                              type="checkbox"
                              checked={chosen.has(item.id)}
                              disabled={busy}
                              onChange={(event) => tick([item.id], event.target.checked)}
                            />
                            <span>
                              {item.title}
                              {item.where && <span className="changeFrom"> from {item.where}</span>}
                            </span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
          {proposal.left_out && <p className="hint">Part of the suggestion was left out, as it did not fit this folder.</p>}
          <div className="changesActions">
            <button
              type="button"
              className="button small primary"
              disabled={busy || !chosen.size}
              onClick={() => void settle(client.applyChanges(messageId, all.filter((part) => chosen.has(part))))}
            >
              {busy ? "Working…" : chosen.size === all.length ? "Apply all" : `Apply ${chosen.size} of ${all.length}`}
            </button>
            {!proposal.dismissed && (
              <button type="button" className="button small" disabled={busy} onClick={() => void settle(client.dismissChanges(messageId))}>
                Don’t apply
              </button>
            )}
          </div>
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
