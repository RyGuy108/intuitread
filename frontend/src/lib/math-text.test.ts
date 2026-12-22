import { describe, expect, it } from "vitest";

import { splitMath } from "./math-text";

const math = (text: string) => splitMath(text).filter((p) => p.kind === "math").map((p) => p.value);

describe("splitMath", () => {
  it("finds the formulas in an arXiv abstract", () => {
    expect(splitMath("at $z\\gtrsim4$, about $80\\%$ of them")).toEqual([
      { kind: "text", value: "at " },
      { kind: "math", value: "z\\gtrsim4" },
      { kind: "text", value: ", about " },
      { kind: "math", value: "80\\%" },
      { kind: "text", value: " of them" },
    ]);
    expect(math("$O(n)$ and \\(x\n+ y\\) and \\[z\\]")).toEqual(["O(n)", "x\n+ y", "z"]);
  });

  it("leaves money and plain text alone", () => {
    for (const text of ["It costs $5 and $10 more", "a snake_case *name*", "", "one $ sign", "$100 to $200"]) {
      expect(math(text)).toEqual([]);
      expect(splitMath(text).map((p) => p.value).join("")).toBe(text);
    }
  });

  it("drops the text commands authors leave behind", () => {
    expect(splitMath("an \\emph{open} question, 5\\% of ``cases''")).toEqual([
      { kind: "text", value: "an open question, 5% of “cases”" },
    ]);
  });
});
