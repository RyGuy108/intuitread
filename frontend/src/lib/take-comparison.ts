import { client, type Level, type TakeComparison, type TakePoint, type TakeVerdict } from "./api";

export interface ComparisonState {
  found: TakeComparison | null;
  /** The points so far while a comparison is being written, otherwise null. */
  writing: TakePoint[] | null;
  error: string | null;
}

const NOTHING: ComparisonState = { found: null, writing: null, error: null };

/** Too little to compare: the AI would only list the whole paper as missing. */
export const MIN_WORDS = 5;
export const longEnough = (take: string): boolean => take.trim().split(/\s+/).filter(Boolean).length >= MIN_WORDS;

export const VERDICTS: Array<{ id: TakeVerdict; title: string }> = [
  { id: "differs", title: "The paper says something different" },
  { id: "missed", title: "Not in your summary" },
  { id: "supported", title: "Backed by the paper" },
  { id: "not_in_paper", title: "Not found in the paper" },
];

/**
 * The comparisons of this visit, by paper. Kept outside the panel, so that one goes on, and is
 * there, when the reader looks at another tab meanwhile.
 */
class ComparisonStore {
  private states = new Map<string, ComparisonState>();
  private listeners = new Set<() => void>();

  get = (paperId: string): ComparisonState => this.states.get(paperId) ?? NOTHING;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(paperId: string, change: Partial<ComparisonState>): void {
    this.states.set(paperId, { ...this.get(paperId), ...change });
    for (const listener of this.listeners) listener();
  }

  /** Show the one saved earlier. Failing to is no news: the reader can still compare. */
  async load(paperId: string): Promise<void> {
    if (this.states.has(paperId)) return;
    const found = await client.comparison(paperId).catch(() => null);
    if (found && !this.states.has(paperId)) this.set(paperId, { found });
  }

  /** Take up a newer one, written outside this page. */
  async refresh(paperId: string): Promise<void> {
    if (this.get(paperId).writing) return;
    const found = await client.comparison(paperId).catch(() => null);
    const now = this.get(paperId);
    if (found && !now.writing && found.created_at !== now.found?.created_at) this.set(paperId, { found, error: null });
  }

  async compare(paperId: string, take: string, level: Level): Promise<void> {
    if (this.get(paperId).writing) return;
    this.set(paperId, { writing: [], error: null });
    try {
      const found = await client.compareTake(paperId, take.trim(), level, (writing) => this.set(paperId, { writing }));
      this.set(paperId, { found, writing: null });
    } catch (caught) {
      this.set(paperId, { writing: null, error: (caught as Error).message });
    }
  }
}

export const comparisons = new ComparisonStore();
