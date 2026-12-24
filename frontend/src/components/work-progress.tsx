"use client";

import { useEffect, useState } from "react";

import { client, type Prep } from "@/lib/api";
import { percentDone, stepAt, type WorkStep } from "@/lib/work-progress";
import { SearchSteps } from "./search-progress";

const TICK_MS = 250;
const ASK_MS = 700;

const now = () => performance.now() / 1000;

/**
 * What the AI is doing, step by step, with an estimate of how far it is. `current` is the step the
 * server reports; without it the steps follow their usual times.
 */
export function WorkProgress({ steps, current }: { steps: WorkStep[]; current?: string }) {
  const [started] = useState(now);
  const [time, setTime] = useState(started);
  const [reached, setReached] = useState({ key: current, at: started });
  if (current !== reached.key) setReached({ key: current, at: time });

  useEffect(() => {
    const timer = window.setInterval(() => setTime(now()), TICK_MS);
    return () => window.clearInterval(timer);
  }, []);

  const told = steps.findIndex((step) => step.key === current);
  const { index, since } = told < 0 ? stepAt(steps, time - started) : { index: told, since: time - reached.at };
  const percent = percentDone(steps, index, since);
  return (
    <div className="workProgress">
      <div className="workMeter">
        <span className="progressBar" aria-hidden>
          <span style={{ width: `${percent}%` }} />
        </span>
        <span className="num" title="An estimate, from how long this usually takes">
          About {percent}%
        </span>
      </div>
      <SearchSteps steps={steps} current={steps[index].key} />
    </div>
  );
}

/** The progress of a Guide or summary being written, as the server reports it. */
export function WriteProgress({ paperId, what, steps }: { paperId: string; what: keyof Prep["writing"]; steps: WorkStep[] }) {
  const [step, setStep] = useState<string>(steps[0].key);

  useEffect(() => {
    let stopped = false;
    let timer = 0;
    const ask = () =>
      void client
        .prep(paperId)
        .then(
          // Not listed: not begun yet, or just finished. Either way the step stays as it is.
          ({ writing }) => !stopped && writing[what] && setStep(writing[what]),
          () => undefined,
        )
        .then(() => {
          if (!stopped) timer = window.setTimeout(ask, ASK_MS);
        });
    ask();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [paperId, what]);

  return <WorkProgress steps={steps} current={step} />;
}
