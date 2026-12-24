"use client";

import { useEffect, useState } from "react";

import { client, type PaperCost } from "@/lib/api";
import { costRows, dollars } from "@/lib/paper-cost";

/** What the AI has cost on this paper so far, and on the average paper. */
export function PaperCostView({ paperId }: { paperId: string }) {
  const [cost, setCost] = useState<PaperCost | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    client.cost(paperId).then(
      (found) => !cancelled && setCost(found),
      (caught: Error) => !cancelled && setError(caught.message),
    );
    return () => {
      cancelled = true;
    };
  }, [paperId]);

  if (error) return <p className="error" role="alert">{error}</p>;
  if (!cost) return <p className="hint">Adding it up…</p>;
  if (!cost.calls) return <p className="hint">Nothing counted for this paper yet.</p>;
  const { papers, cost_usd: spent } = cost.library;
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
            <td>{dollars(cost.cost_usd)}</td>
          </tr>
        </tfoot>
      </table>
      <p className="hint">
        {papers > 1 && `Your ${papers} papers average ${dollars(spent / papers)} each. `}
        Worked out from the tokens each call used, at Anthropic&rsquo;s and OpenAI&rsquo;s list prices.
        {cost.tasks.some((task) => task.on_plan) &&
          " Calls on your ChatGPT plan are not billed; they count toward the plan's limits."}
        {cost.unpriced_calls > 0 && " Models whose price isn't known are left out of the total."}
      </p>
    </>
  );
}
