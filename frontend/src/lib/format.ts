/** "Vaswani et al. · 2017": the short author line used in lists. */
export function authorLine(authors: string[], year: number | null): string {
  const surname = (name: string) => name.trim().split(/\s+/).at(-1) ?? name;
  const names = authors.length
    ? authors.length > 2
      ? `${surname(authors[0])} et al.`
      : authors.map(surname).join(" and ")
    : "Unknown authors";
  return year ? `${names} · ${year}` : names;
}
