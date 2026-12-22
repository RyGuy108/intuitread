import { parseName } from "./citation";

/** "Vaswani et al. · 2017": the short author line used in lists. */
export function authorLine(authors: string[], year: number | null): string {
  // "van den Akker" keeps its particles, and a group such as {Open Science Collaboration} its name.
  const surname = (name: string) => {
    const parsed = parseName(name);
    return parsed.literal ?? parsed.family ?? name;
  };
  const names = authors.length
    ? authors.length > 2
      ? `${surname(authors[0])} et al.`
      : authors.map(surname).join(" and ")
    : "Unknown authors";
  return year ? `${names} · ${year}` : names;
}
