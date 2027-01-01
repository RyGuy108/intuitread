import { describe, expect, it } from "vitest";

import { bareToLatex, displayMath, markBareMath, splitMath } from "./math-text";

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

describe("math written without dollar signs", () => {
  it("is typeset", () => {
    expect(math("paths of length O(log_k n), or O(n/k)")).toEqual(["O(\\log_k n)", "O(n/k)"]);
    expect(math("O(n·d²) and O(k * n log(n)) with d_model = 512 and n^2")).toEqual([
      "O(n \\cdot d^2)",
      "O(k \\cdot n \\log(n))",
      "d_{\\text{model}}",
      "n^2",
    ]);
    expect(bareToLatex("O(n sqrt(n))")).toBe("O(n \\sqrt{n})");
  });

  it("leaves words and names alone", () => {
    for (const text of ["O(the usual thing)", "snake_case and x_train_data", "file_name", "C (O)", "NO(x)"]) {
      expect(math(text)).toEqual([]);
    }
  });

  it("is marked in Markdown, except in code, formulas and links", () => {
    expect(markBareMath("**O(log_k n)** steps")).toBe("**$O(\\log_k n)$** steps");
    for (const text of ["`O(n^2)`", "$O(n^2)$", "$$O(n)$$", "```\nO(n)\n```", "[[A O(n) sort]]", "https://x.org/O(n)"]) {
      expect(markBareMath(text)).toBe(text);
    }
  });
});

describe("displayMath", () => {
  it("gives a formula on a line to itself lines of its own", () => {
    expect(displayMath("So:\n\n$$\\frac{1}{2}$$\n\nDone.")).toBe("So:\n\n$$\n\\frac{1}{2}\n$$\n\nDone.");
    expect(displayMath("- one\n  $$x$$")).toBe("- one\n  $$\n  x\n  $$");
    expect(displayMath("> $$x$$")).toBe("> $$\n> x\n> $$");
  });

  it("leaves the others as they are", () => {
    for (const text of ["Here $$x$$ is in a sentence.", "$$\nx\n$$", "$$a$$ and $$b$$", "```\n$$x$$\n```", "$5 and $6"]) expect(displayMath(text)).toBe(text);
  });
});
