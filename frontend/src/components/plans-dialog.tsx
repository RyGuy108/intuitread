"use client";

import { useEffect, useState } from "react";

import { client, type UsageHistory } from "@/lib/api";
import { amount } from "@/lib/credit-text";
import { useCredits } from "@/lib/credits";
import { openFeedback } from "@/lib/feedback";

import { Dialog } from "./dialog";

/** What each plan includes in a month. */
export function PlanTable({ plans, current }: { plans: UsageHistory["plans"]; current: string | null }) {
  return (
    <table className="costTable creditPlans">
      <thead>
        <tr>
          <th scope="col">Each month</th>
          <th scope="col">Credits</th>
          <th scope="col">New papers</th>
        </tr>
      </thead>
      <tbody>
        {plans.map((plan) => (
          <tr key={plan.label} className={plan.label === current ? "current" : ""}>
            <th scope="row">
              {plan.label}
              {plan.label === current && <small>Your plan</small>}
              {plan.label.startsWith("Team ") && <small>For each person who uses AI, shared by them</small>}
            </th>
            <td>{amount(plan.credits)}</td>
            <td>{plan.papers}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** What Upgrade opens. Nothing can be bought in the app yet, and it says so. */
export function PlansDialog({ onClose }: { onClose: () => void }) {
  const usage = useCredits();
  const [plans, setPlans] = useState<UsageHistory["plans"] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    client.usageHistory(-new Date().getTimezoneOffset()).then(
      (found) => setPlans(found.plans),
      (caught: Error) => setError(caught.message),
    );
  }, []);
  return (
    <Dialog title="Plans" className="creditsDialog" onClose={onClose}>
      <p className="hint">Every plan has every feature. They differ in how much AI they include.</p>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : plans ? (
        <PlanTable plans={plans} current={usage?.plan ?? null} />
      ) : (
        <p className="hint" role="status">
          Loading the plans…
        </p>
      )}
      {usage && !usage.plan && <p className="hint">This copy of IntuitRead has no limits: you pay the AI’s maker yourself.</p>}
      <p className="hint">
        Paid plans can’t be bought yet.{" "}
        <button
          type="button"
          className="textButton"
          onClick={() => {
            onClose();
            openFeedback("other");
          }}
        >
          Tell us you would like one
        </button>
      </p>
    </Dialog>
  );
}
