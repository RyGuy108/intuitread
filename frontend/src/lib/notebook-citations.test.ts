import { describe, expect, it } from "vitest";

import { pageChoice, typedPages, type CitedWork } from "./notebook-citations";

const work = (more: Partial<CitedWork> = {}) => ({ id: "a", title: "A paper", authors: [], year: 2020, page_count: 10, created_at: "", ...more }) as CitedWork;
const journal = work({ page_range: "101-110" });

describe("choosing the page of a citation", () => {
  it("takes a page or several, however they are typed", () => {
    for (const query of ["3", "p3", "p. 3", "page 3", " 3 "]) expect(typedPages(query, work())).toEqual([{ page: 3, pageEnd: null, printed: null }]);
    for (const query of ["3-5", "3–5", "pp. 3 - 5", "pages 3-5"]) expect(typedPages(query, work())).toEqual([{ page: 3, pageEnd: 5, printed: null }]);
  });

  it("offers no page the paper doesn't have", () => {
    for (const query of ["0", "11", "5-3", "9-12", "3-3"]) expect(typedPages(query, work())).toEqual([]);
    expect(typedPages("400", work({ page_count: undefined }))).toEqual([{ page: 400, pageEnd: null, printed: null }]);
  });

  it("is not in the way of a figure or a word", () => {
    for (const query of ["", "figure 3", "3 layers", "table"]) expect(typedPages(query, work())).toEqual([]);
  });

  it("finds a page by the number printed on it, and says so", () => {
    expect(pageChoice(journal, 3)).toEqual({ page: 3, pageEnd: null, printed: "103" });
    expect(typedPages("103", journal)).toEqual([{ page: 3, pageEnd: null, printed: "103" }]);
    expect(typedPages("103-105", journal)).toEqual([{ page: 3, pageEnd: 5, printed: "103-105" }]);
    expect(typedPages("3", journal)).toEqual([{ page: 3, pageEnd: null, printed: "103" }]);
  });
});
