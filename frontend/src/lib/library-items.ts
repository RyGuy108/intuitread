import type { PaperSummary, WebLink } from "./api";
import { linkTitle } from "./web-links";

export type SortKey = "opened" | "added" | "title" | "year";

/** What a list of the library holds: papers, and the websites saved beside them. */
export type LibraryItem = { kind: "paper"; id: string; paper: PaperSummary } | { kind: "website"; id: string; link: WebLink };

/** A website has no year, and when it was opened is not known. */
function sortable(item: LibraryItem) {
  return item.kind === "paper"
    ? { title: item.paper.title, year: item.paper.year ?? 0, opened: item.paper.last_opened_at ?? "", created: item.paper.created_at }
    : { title: linkTitle(item.link), year: 0, opened: "", created: item.link.created_at };
}

/** Papers and websites as one list, in the order the reader picked. */
export function libraryItems(papers: PaperSummary[], links: WebLink[], sort: SortKey): LibraryItem[] {
  const items: LibraryItem[] = [
    ...papers.map((paper) => ({ kind: "paper" as const, id: paper.id, paper })),
    ...links.map((link) => ({ kind: "website" as const, id: link.id, link })),
  ];
  return items
    .map((item) => ({ item, by: sortable(item) }))
    .sort(({ by: a }, { by: b }) => {
      if (sort === "title") return a.title.localeCompare(b.title);
      if (sort === "year") return b.year - a.year;
      // What was never opened goes last, newest first.
      if (sort === "opened" && a.opened !== b.opened) return b.opened.localeCompare(a.opened);
      return b.created.localeCompare(a.created);
    })
    .map(({ item }) => item);
}
