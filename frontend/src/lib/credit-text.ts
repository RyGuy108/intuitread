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
  notebook: "Asking from a notebook",
  library: "Asking your library",
  map: "Reading maps",
  review: "Literature reviews",
  draft_check: "Checking drafts",
  evidence: "Evidence tables",
};
export const taskName = (task: string): string => TASKS[task] ?? task;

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
  /** What is said beside the coin: "64%" and "left", or what was used where nothing limits it. */
  number: string;
  words: string;
  /** How much is left of the plan or budget, from 0 to 1, or null without either. */
  share: number | null;
  state: "fine" | "low" | "out";
}

/** The part that is left, as a whole percentage. Rounded down, but never to 0 while some is left. */
export function percentLeft(share: number): string {
  if (share > 0 && share < 0.01) return "Under 1%";
  // The small addition keeps 0.29 * 100 = 28.999999999999996 from becoming 28.
  return `${Math.floor(share * 100 + 1e-9)}%`;
}

/** Under a fifth of the plan is low. */
const LOW = 0.2;

export function meterOf(usage: Usage, budget: number | null): Meter {
  if (usage.included !== null && usage.left !== null) {
    const share = Math.min(Math.max(usage.left / (usage.included + usage.extra), 0), 1);
    return {
      number: percentLeft(share),
      words: "left",
      share,
      state: usage.left <= 0 ? "out" : usage.left < usage.included * LOW ? "low" : "fine",
    };
  }
  if (budget === null) return { number: amount(usage.used), words: "credits used", share: null, state: "fine" };
  const share = Math.max((budget - usage.used) / budget, 0);
  return { number: percentLeft(share), words: "left", share, state: share <= 0 ? "out" : share <= LOW ? "low" : "fine" };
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

const MONTH = new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" });
const DATE = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** What to call months given by their first day, newest first: "January", or "Jan 15 to Feb 15" on
 * a plan whose months start on another day than the 1st. */
export function monthNames(starts: string[]): string[] {
  const whole = starts.every((start) => start.endsWith("-01"));
  return starts.map((start, index) => {
    if (whole) return MONTH.format(new Date(start));
    const from = DATE.format(new Date(start));
    return index ? `${from} to ${DATE.format(new Date(starts[index - 1]))}` : `Since ${from}`;
  });
}

/** Today where the reader is, as YYYY-MM-DD. */
export const localDay = (now: Date): string => new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
