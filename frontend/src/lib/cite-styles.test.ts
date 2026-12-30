import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { parseIndex, readStyle, searchStyles } from "./cite-styles";

const styles = parseIndex(readFileSync(fileURLToPath(new URL("../../public/csl/index.tsv", import.meta.url)), "utf8"));
const first = (query: string) => searchStyles(styles, query)[0]?.title;

describe("the list of styles", () => {
  it("names a style with rules for every journal that has none of its own", () => {
    expect(styles.length).toBeGreaterThan(10_000);
    const own = new Set(styles.filter((style) => !style.parent).map((style) => style.id));
    expect(styles.filter((style) => style.parent && !own.has(style.parent))).toEqual([]);
    expect(styles.every((style) => style.id && style.title && !style.title.includes("&amp;"))).toBe(true);
  });

  it("finds a journal by its name, the exact one first", () => {
    expect(first("cell")).toBe("Cell");
    expect(first("science")).toBe("Science");
    expect(first("plos one")).toBe("PLOS ONE");
    expect(first("physical review letters")).toBe("Physical Review Letters");
    expect(searchStyles(styles, "ecologia bogota").length + searchStyles(styles, "Biology & Philosophy").length).toBeGreaterThan(0);
    expect(searchStyles(styles, "no such journal anywhere")).toEqual([]);
    expect(searchStyles(styles, "  ")).toEqual([]);
  });
});

describe("readStyle", () => {
  const file = (inside: string) => `<?xml version="1.0"?><style xmlns="http://purl.org/net/xbiblio/csl" version="1.0">${inside}</style>`;

  it("reads what a style is called and whether it has rules", () => {
    expect(readStyle(file('<info><title>Law &amp; Order</title><category citation-format="numeric"/></info><citation/><bibliography/>'))).toEqual({
      title: "Law & Order",
      numeric: true,
      parent: null,
      complete: true,
    });
    const journal = '<info><title>Cell Reports</title><link href="http://www.zotero.org/styles/cell" rel="independent-parent"/></info>';
    expect(readStyle(file(journal))).toMatchObject({ parent: "cell", complete: false });
  });

  it("turns down a file that is something else", () => {
    expect(readStyle("<html><title>Not found</title></html>")).toBeNull();
    expect(readStyle("")).toBeNull();
  });
});
