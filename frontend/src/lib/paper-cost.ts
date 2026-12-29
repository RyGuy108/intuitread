import type { PaperCost } from "./api";
import { amount, taskName } from "./credit-text";

/** "claude-sonnet-5-6" as "Sonnet 5.6", "gpt-6.2-sol" as "GPT-6.2 Sol"; any other name as it is. */
export function modelName(id: string): string {
  const gpt = /^gpt-(\d+(?:\.\d+)?)-([a-z]+)$/.exec(id);
  if (gpt) return `GPT-${gpt[1]} ${gpt[2][0].toUpperCase()}${gpt[2].slice(1)}`;
  const found = /^claude-([a-z]+)-(\d+(?:-\d{1,2})?)$/.exec(id);
  if (!found) return id;
  return `${found[1][0].toUpperCase()}${found[1].slice(1)} ${found[2].replace("-", ".")}`;
}

export interface CostRow {
  key: string;
  label: string;
  detail: string;
  cost: string;
}

export function costRows(cost: PaperCost): CostRow[] {
  return cost.tasks.map(({ task, model, calls, credits, on_plan }) => ({
    key: `${task} ${model}${on_plan ? " plan" : ""}`,
    label: taskName(task),
    detail: `${modelName(model)}, ${calls} ${calls === 1 ? "call" : "calls"}`,
    cost: on_plan ? "on your plan" : credits === null ? "not known" : amount(credits),
  }));
}
