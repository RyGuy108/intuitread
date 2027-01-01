import type { NotebookSummary, PaperSummary } from "./api";

export type RecentItem = { id: string; at: string; opened: boolean } & ({ kind: "paper"; paper: PaperSummary } | { kind: "notebook"; notebook: NotebookSummary });

const MOST = 20;

/** Papers and notebooks together, what was used last first. A paper that was never opened counts from when it was added. */
export function recentItems(papers: PaperSummary[], notebooks: NotebookSummary[]): RecentItem[] {
  const time = (iso: string) => new Date(iso).getTime();
  return [
    ...papers.map((paper): RecentItem => ({ kind: "paper", id: paper.id, at: paper.last_opened_at ?? paper.created_at, opened: !!paper.last_opened_at, paper })),
    ...notebooks.map((notebook): RecentItem => ({ kind: "notebook", id: notebook.id, at: notebook.updated_at, opened: true, notebook })),
  ]
    .sort((a, b) => time(b.at) - time(a.at))
    .slice(0, MOST);
}
