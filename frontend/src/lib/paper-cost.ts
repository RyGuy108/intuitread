import type { PaperCost } from "./api";

const TASKS: Record<string, string> = {
  notes: "Reading notes",
  guide: "Guide",
  summary: "AI summary",
  question: "Questions",
  explain: "Explanations",
  find: "Find",
  organize: "Changing your library",
  connect: "Connecting passages",
  compare: "Comparing your summary",
  concept: "Explaining terms",
  keep_ready: "Keeping the paper ready",
};

/** Dollars, to the tenth of a cent under a dollar: most calls cost a cent or two. */
export function dollars(amount: number): string {
  if (amount > 0 && amount < 0.001) return "under $0.001";
  return `$${amount.toFixed(amount < 1 ? 3 : 2)}`;
}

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
  return cost.tasks.map(({ task, model, calls, cost_usd, on_plan }) => ({
    key: `${task} ${model}${on_plan ? " plan" : ""}`,
    label: TASKS[task] ?? task,
    detail: `${modelName(model)}, ${calls} ${calls === 1 ? "call" : "calls"}`,
    cost: on_plan ? "on your plan" : cost_usd === null ? "not known" : dollars(cost_usd),
  }));
}
