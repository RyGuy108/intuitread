import { describe, expect, it } from "vitest";

import { findMentions, objectLinks, type PaperObject } from "./objects";

const object = (label: string, page = 9): PaperObject => ({
  kind: label.startsWith("F") ? "figure" : label.startsWith("T") ? "table" : "equation",
  label,
  caption: "",
  page,
  box: null,
  region: { left: 100, right: 500, top: 300, bottom: 400 },
});
const OBJECTS = ["Figure 1", "Figure 2", "Figure 3", "Figure 3.1", "Figure A.1", "Table 1", "Table 2", "Table IV", "Equation 2", "Equation 3", "Equation 5", "Equation 7a"].map((label) => object(label));
const named = (text: string) => findMentions(text, OBJECTS).map((each) => [text.slice(each.start, each.end), each.object.label]);

describe("findMentions", () => {
  it("reads the ways papers name a figure, table or equation", () => {
    expect(named("see Figure 2. Then Fig. 3b, fig 1 (left) and Tab. 2")).toEqual([
      ["Figure 2", "Figure 2"],
      ["Fig. 3b", "Figure 3"],
      ["fig 1", "Figure 1"],
      ["Tab. 2", "Table 2"],
    ]);
    expect(named("Eq. (5), Eqn.(2), equation 3 and Equation (7)")).toEqual([
      ["Eq. (5)", "Equation 5"],
      ["Eqn.(2)", "Equation 2"],
      ["equation 3", "Equation 3"],
      ["Equation (7)", "Equation 7a"],
    ]);
    expect(named("Figure 3.1, Figure A.1, TABLE IV")).toEqual([
      ["Figure 3.1", "Figure 3.1"],
      ["Figure A.1", "Figure A.1"],
      ["TABLE IV", "Table IV"],
    ]);
  });

  it("follows lists and ranges, past a number it does not know", () => {
    expect(named("Figures 1, 8, and 3 show")).toEqual([
      ["Figures 1", "Figure 1"],
      ["3", "Figure 3"],
    ]);
    expect(named("Eqs. (2)–(5)").map(([, label]) => label)).toEqual(["Equation 2", "Equation 5"]);
    expect(named("Table 1 and 2").map(([, label]) => label)).toEqual(["Table 1", "Table 2"]);
  });

  it("takes a number alone only where it can be an equation", () => {
    expect(named("substituting into (5) and from (3)").map(([text]) => text)).toEqual(["(5)", "(3)"]);
    expect(named("we (2) train and (3) test 5 models")).toEqual([]);
  });

  it("leaves out what the paper does not have, and counts after a table", () => {
    expect(named("Figure 12 of [3], Table 2, 1 model, configure 2")).toEqual([["Table 2", "Table 2"]]);
  });
});

describe("objectLinks", () => {
  const size = { width: 600, height: 800 };
  const line = (text: string, top: number) => ({ text, left: 100, right: 100 + text.length * 5, top, bottom: top + 10, height: 10 });

  it("makes a name broken across two lines clickable on both", () => {
    const links = objectLinks([line("as shown in Figure", 100), line("2 of the paper", 112)], 1, OBJECTS, size);
    expect(links.map((link) => link.object?.label)).toEqual(["Figure 2", "Figure 2"]);
  });

  it("does not link a figure to itself from its own caption", () => {
    const own = [object("Figure 2", 1)];
    expect(objectLinks([line("Figure 2: The model.", 380)], 1, own, size)).toEqual([]);
    expect(objectLinks([line("Figure 2 shows the model.", 500)], 1, own, size)).toHaveLength(1);
  });
});
