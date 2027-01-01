import { parseName } from "./citation";

/** "Vaswani et al.", or both names when there are two. */
export function shortAuthors(authors: string[]): string {
  // "van den Akker" keeps its particles, and a group such as {Open Science Collaboration} its name.
  const surname = (name: string) => {
    const parsed = parseName(name);
    return parsed.literal ?? parsed.family ?? name;
  };
  if (!authors.length) return "Unknown authors";
  return authors.length > 2 ? `${surname(authors[0])} et al.` : authors.map(surname).join(" and ");
}

/** "Vaswani et al. (2017)": how a paper is named in running text. */
export function authorsAndYear(authors: string[], year: number | null): string {
  return `${shortAuthors(authors)}${year ? ` (${year})` : ""}`;
}

/** "Vaswani et al. · 2017": the short author line used in the library. */
export function authorLine(authors: string[], year: number | null): string {
  const names = shortAuthors(authors);
  return year ? `${names} · ${year}` : names;
}

const DAY = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

/** "today", "3 days ago", or the date when it is longer ago. */
export function relativeDay(iso: string): string {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  return DAY.format(new Date(iso));
}

const MONTH_DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

/** The day by the calendar: "Today", "Yesterday", "Dec 28", or with its year when that is long ago. */
export function calendarDay(iso: string, now = new Date()): string {
  const then = new Date(iso);
  const midnight = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(then)) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return (days < 300 ? MONTH_DAY : DAY).format(then);
}
