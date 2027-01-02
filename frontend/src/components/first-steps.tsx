"use client";

import { useEffect, useState } from "react";

import { client, type Starter } from "@/lib/api";
import { loadCredits } from "@/lib/credits";
import { useOnReturn } from "@/lib/use-on-return";

import { Check } from "./icons";

const STEPS: Record<Starter["name"], { title: string; how: string }> = {
  paper: { title: "Add your first paper", how: "Upload a PDF, or paste an arXiv ID, DOI or link." },
  note: { title: "Mark a passage that matters", how: "Open a paper, then highlight a sentence or write a note in the margin." },
  write: { title: "Write your first 50 words", how: "Start a notebook and say what the paper claims, in your own words." },
};
const HIDDEN = "intuitread.first-steps-hidden";
const wasHidden = () => {
  try {
    return localStorage.getItem(HIDDEN) === "1";
  } catch {
    return false;
  }
};

/** Three things to do on a new account, each of which gives credits. Gone once all of them have. */
export function FirstSteps({ onHome = false, changed }: { onHome?: boolean; /** Looks again when this changes. */ changed?: unknown }) {
  const [steps, setSteps] = useState<Starter[]>([]);
  const [hidden, setHidden] = useState(() => onHome && wasHidden());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Without them, nothing is missing that would be looked for.
  const load = () => client.starters().then(setSteps, () => undefined);
  useEffect(() => void load(), [changed]);
  useOnReturn(() => void load());

  async function claim(name: Starter["name"]) {
    setBusy(true);
    setError(null);
    try {
      await client.claimStarter(name);
      await Promise.all([load(), loadCredits()]);
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (hidden || !steps.some((step) => !step.claimed)) return null;
  const Heading = onHome ? "h2" : "h3";
  return (
    <section className={`firstSteps ${onHome ? "onHome" : ""}`} aria-labelledby="first-steps">
      <header>
        <Heading id="first-steps">First steps, for free credits</Heading>
        {onHome && (
          <button
            type="button"
            className="textButton quiet"
            title="They stay in Settings, under Credits"
            onClick={() => {
              setHidden(true);
              try {
                localStorage.setItem(HIDDEN, "1");
              } catch {
                // Then only until the page is opened again.
              }
            }}
          >
            Hide
          </button>
        )}
      </header>
      <ul>
        {steps.map(({ name, credits, done, claimed }) => (
          <li key={name}>
            {done ? <Check /> : <span className="stepOpen" aria-hidden />}
            <div>
              <p>
                {STEPS[name].title}
                {done && <span className="visuallyHidden"> (done)</span>}
              </p>
              {!done && <p className="hint">{STEPS[name].how}</p>}
            </div>
            {done && !claimed ? (
              <button type="button" className="button small" disabled={busy} onClick={() => void claim(name)}>
                Get {credits} credits
              </button>
            ) : (
              <span className="stepCredits">{claimed ? `${credits} credits added` : `${credits} credits`}</span>
            )}
          </li>
        ))}
      </ul>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
