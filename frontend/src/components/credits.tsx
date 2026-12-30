"use client";

import { useState } from "react";
import { createPortal } from "react-dom";

import { amount, inCredits, meterOf } from "@/lib/credit-text";
import { useBudget, useCredits, useGain } from "@/lib/credits";
import { laterComponent } from "@/lib/later";

import { CoinIcon } from "./icons";

const CreditsDialog = laterComponent(() => import("./credits-dialog").then((code) => code.CreditsDialog));

/** The credits left this month, or used where nothing limits them. Opens where they went. */
export function CreditMeter({ compact = false }: { compact?: boolean }) {
  const usage = useCredits();
  const budget = useBudget();
  const gain = useGain();
  const [open, setOpen] = useState(false);
  if (!usage) return null;
  const meter = meterOf(usage, budget);
  return (
    <>
      <button
        type="button"
        className={`${compact ? "barButton" : "navLink"} creditMeter ${meter.state}`}
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-label={`${meter.number} ${meter.words} this month. See where they went.`}
        title={compact ? `${meter.number} ${meter.words} this month` : undefined}
      >
        <CoinIcon />
        <span className="creditCount">
          <strong>{meter.number}</strong>
          {!compact && ` ${meter.words}`}
        </span>
        {gain !== null && (
          <span className="creditGain" key={gain}>
            {usage.left === null ? "+" : "−"}
            {amount(gain)}
          </span>
        )}
        {!compact && meter.share !== null && <CreditBar share={meter.share} />}
      </button>
      <span className="visuallyHidden" role="status">
        {gain !== null && `Used ${inCredits(gain)}.`}
      </span>
      {/* On a narrow window the sidebar slides, and would carry a popup inside it along. */}
      {open && createPortal(<CreditsDialog onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

export function CreditBar({ share }: { share: number }) {
  return (
    <span className="creditBar" aria-hidden>
      <span style={{ width: `${share * 100}%` }} />
    </span>
  );
}
