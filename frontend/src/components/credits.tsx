"use client";

import { useState } from "react";
import { createPortal } from "react-dom";

import { amount, inCredits, meterOf } from "@/lib/credit-text";
import { useBudget, useCredits, useGain } from "@/lib/credits";
import { laterComponent } from "@/lib/later";

import { CoinIcon } from "./icons";

const CreditsDialog = laterComponent(() => import("./credits-dialog").then((code) => code.CreditsDialog));

/**
 * How much of this month's usage is left, as a percentage. Without a plan or a budget there is
 * nothing to take a percentage of: the sidebar then says what was used, and the reader's bar
 * (compact) shows nothing. Opens where the credits went.
 */
export function CreditMeter({ compact = false }: { compact?: boolean }) {
  const usage = useCredits();
  const budget = useBudget();
  const gain = useGain();
  const [open, setOpen] = useState(false);
  if (!usage) return null;
  const meter = meterOf(usage, budget);
  const limited = meter.share !== null;
  if (compact && !limited) return null;
  return (
    <>
      <button
        type="button"
        className={`${compact ? "barButton" : "navLink"} creditMeter ${meter.state}`}
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-label={limited ? `${meter.number} of this month’s AI usage left. See where it went.` : `${meter.number} ${meter.words} this month. See where they went.`}
        title={compact ? `${meter.number} of this month’s AI usage left` : undefined}
      >
        <CoinIcon />
        <span className="creditCount">
          <strong>{meter.number}</strong> {meter.words}
        </span>
        {/* Credits beside a percentage would be two units in one place. */}
        {gain !== null && !limited && (
          <span className="creditGain" key={gain}>
            +{amount(gain)}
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
