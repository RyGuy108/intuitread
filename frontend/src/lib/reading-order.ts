/**
 * Puts papers the reader adds into a reading order. Each goes before the first paper that came
 * out later, so a foundation is read before the work that builds on it; the rest stay as they are.
 */
export function placeByYear<T extends { year: number | null }>(order: T[], extra: T[]): T[] {
  const placed = [...order];
  for (const paper of extra) {
    const at = paper.year === null ? -1 : placed.findIndex((other) => other.year !== null && other.year > paper.year!);
    placed.splice(at < 0 ? placed.length : at, 0, paper);
  }
  return placed;
}
