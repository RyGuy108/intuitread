"use client";

import { useEffect, useState } from "react";

import { client, type PaperCost } from "@/lib/api";
import { amount, dollars, inCredits } from "@/lib/credit-text";
import { useCredits } from "@/lib/credits";
import { costRows } from "@/lib/paper-cost";

/** The credits this paper has used so far, and the average paper. */
export function PaperCostView({ paperId }: { paperId: string }) {
  const [cost, setCost] = useState<PaperCost | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Added up again when more has been used.
  const used = useCredits()?.used;

  useEffect(() => {
    let cancelled = false;
    client.cost(paperId).then(
      (found) => !cancelled && setCost(found),
      (caught: Error) => !cancelled && setError(caught.message),
    );
    return () => {
      cancelled = true;
    };
  }, [paperId, used]);

  if (error) return <p className="error" role="alert">{error}</p>;
  if (!cost) return <p className="hint">Adding it up…</p>;
  if (!cost.calls) return <p className="hint">Nothing counted for this paper yet.</p>;
  const { papers, credits: spent } = cost.library;
  return (
    <>
      <table className="costTable">
        <tbody>
          {costRows(cost).map((row) => (
            <tr key={row.key}>
              <th scope="row">
                {row.label}
                <small>{row.detail}</small>
              </th>
              <td>{row.cost}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">This paper so far</th>
            <td>{amount(cost.credits)}</td>
          </tr>
        </tfoot>
      </table>
      <p className="hint">
        {papers > 1 && `Your ${papers} papers average ${inCredits(spent / papers)} each. `}
        {cost.usd_per_credit !== null &&
          `This paper cost about ${dollars(cost.credits * cost.usd_per_credit)} at Anthropic’s and OpenAI’s list prices, as a credit is one cent. `}
        {cost.tasks.some((task) => task.on_plan) &&
          " Calls on your ChatGPT plan use no credits; they count toward the plan's limits."}
        {cost.unpriced_calls > 0 && " Models whose price isn't known are left out of the total."}
      </p>
    </>
  );
}
