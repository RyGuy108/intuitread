import { describe, expect, it } from "vitest";

import { authorLine, shortAuthors } from "./format";

describe("authorLine", () => {
  it.each([
    [["Ashish Vaswani", "Noam Shazeer", "Niki Parmar"], "Vaswani et al. · 2017"],
    [["Olmo van den Akker", "Yann Le Cun"], "van den Akker and Cun · 2017"],
    [["Le Cun, Yann"], "Le Cun · 2017"],
    [["{Open Science Collaboration}"], "Open Science Collaboration · 2017"],
    [[], "Unknown authors · 2017"],
  ])("%j", (authors, line) => {
    expect(authorLine(authors, 2017)).toBe(line);
  });
});

describe("shortAuthors", () => {
  it.each([
    [["Ashish Vaswani", "Noam Shazeer", "Niki Parmar"], "Vaswani et al."],
    [["Sepp Hochreiter", "Jürgen Schmidhuber"], "Hochreiter and Schmidhuber"],
    [[], "Unknown authors"],
  ])("%j", (authors, names) => {
    expect(shortAuthors(authors)).toBe(names);
  });
});
