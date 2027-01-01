import { describe, expect, it } from "vitest";

import type { PaperSummary, WebLink } from "./api";
import { libraryItems } from "./library-items";

const paper = (id: string, more: Partial<PaperSummary>) =>
  ({ id, title: id, year: null, last_opened_at: null, created_at: "2026-01-01", ...more }) as PaperSummary;
const link = (id: string, more: Partial<WebLink>) => ({ id, url: `https://example.org/${id}`, title: id, created_at: "2026-01-01", ...more }) as WebLink;
const ids = (...list: Parameters<typeof libraryItems>) => libraryItems(...list).map(({ id }) => id);

describe("papers and websites in one list", () => {
  const papers = [
    paper("alpha", { year: 2019, last_opened_at: "2026-03-01", created_at: "2026-01-01" }),
    paper("gamma", { year: 2024, created_at: "2026-01-03" }),
  ];
  const links = [link("beta", { created_at: "2026-01-02" }), link("site", { title: null, url: "https://www.delta.org/", created_at: "2026-01-04" })];

  it("goes by date or title, whichever kind each is", () => {
    expect(ids(papers, links, "added")).toEqual(["site", "gamma", "beta", "alpha"]);
    // Without a title yet, a website goes by its address.
    expect(ids(papers, links, "title")).toEqual(["alpha", "beta", "site", "gamma"]);
  });

  it("puts websites after the papers that have a year or were opened", () => {
    expect(ids(papers, links, "year").slice(0, 2)).toEqual(["gamma", "alpha"]);
    expect(ids(papers, links, "opened")).toEqual(["alpha", "site", "gamma", "beta"]);
  });
});
