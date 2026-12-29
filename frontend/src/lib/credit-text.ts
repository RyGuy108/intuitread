import type { Usage } from "./api";

/** What an AI action was for, in the reader's words. Those that are one thing to them share a name. */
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
  folder: "Asking a folder",
  library: "Asking your library",
  map: "Reading maps",
  review: "Literature reviews",
  draft_check: "Checking drafts",
};
export const taskName = (task: string): string => TASKS[task] ?? task;

/** About how many credits things use with the recommended models. From runs on real papers: the
 * Guide and summary averaged $0.163 together, and five questions $0.184. The review was timed on
 * real searches with a stand-in for the AI. */
export const TYPICAL = { guide: 8, summary: 8, question: 4, review: 15 } as const;

const WHOLE = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const TENTHS = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

/** Tenths under ten, as many things use less than one. */
export function amount(credits: number): string {
  if (credits > 0 && credits < 0.1) return "under 0.1";
  return (credits < 9.95 ? TENTHS : WHOLE).format(credits);
}
/** What is left is rounded down, so that nobody is told of a credit that isn't there. */
export const amountLeft = (credits: number): string => (credits < 10 ? TENTHS.format(Math.floor(credits * 10) / 10) : WHOLE.format(Math.floor(credits)));

export const inCredits = (credits: number): string => `${amount(credits)} ${amount(credits) === "1" ? "credit" : "credits"}`;

/** Dollars, to the tenth of a cent under a dollar: most calls cost a cent or two. */
export function dollars(value: number): string {
  if (value > 0 && value < 0.001) return "under $0.001";
  return `$${value.toFixed(value < 1 ? 3 : 2)}`;
}

export interface Meter {
  /** The number beside the coin, and what it counts. */
  number: string;
  words: string;
  /** How much of the bar is filled, from 0 to 1: what is left of a plan, or used of a budget. */
  share: number | null;
  state: "fine" | "low" | "out";
}

/** Under a fifth of the plan is low. */
const LOW = 0.2;

export function meterOf(usage: Usage, budget: number | null): Meter {
  if (usage.included !== null && usage.left !== null) {
    const share = Math.min(usage.left / (usage.included + usage.extra), 1);
    return {
      number: amountLeft(usage.left),
      words: "credits left",
      share,
      state: usage.left <= 0 ? "out" : usage.left < usage.included * LOW ? "low" : "fine",
    };
  }
  const share = budget === null ? null : Math.min(usage.used / budget, 1);
  return {
    number: amount(usage.used),
    words: budget === null ? "credits used" : `of ${amount(budget)} credits`,
    share,
    state: share === null || share < 1 - LOW ? "fine" : share < 1 ? "low" : "out",
  };
}

const DAY = 86_400_000;

/** Every day of the month up to today, as YYYY-MM-DD, with what was used on it. */
export function everyDay(days: Array<{ day: string; credits: number }>, month: string, today: string): Array<{ day: string; credits: number }> {
  const used = new Map(days.map((one) => [one.day, one.credits]));
  const last = Math.max(Date.parse(today), Date.parse(month), ...days.map((one) => Date.parse(one.day)));
  const all = [];
  for (let at = Date.parse(month); at <= last; at += DAY) {
    const day = new Date(at).toISOString().slice(0, 10);
    all.push({ day, credits: used.get(day) ?? 0 });
  }
  return all;
}

/** Today where the reader is, as YYYY-MM-DD. */
export const localDay = (now: Date): string => new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
