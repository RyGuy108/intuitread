import { describe, expect, it } from "vitest";

import { captionRegion, findCaptions, findEquations, missingLabels, trimToInk } from "./gallery";
import { toRawItems, type Block } from "./structure";

const PAGE = { width: 612, height: 792 };
const prose = (text: string, top: number, bottom: number, left = 72, right = 540): Block => ({
  kind: "paragraph",
  text,
  box: { left, right, top, bottom },
});
const LONG = "We train the model on a large corpus of documents and report accuracy on held-out data in every setting.";

describe("findCaptions", () => {
  const page: Block[] = [
    prose(LONG, 72, 120),
    // Axis labels inside the plot are short text, not a boundary.
    { kind: "paragraph", text: "Loss", box: { left: 100, right: 130, top: 200, bottom: 210 } },
    prose("Figure 2: Training loss over time for each model size.", 330, 350),
    prose("Table 1. Accuracy on the test set.", 400, 412),
    prose(LONG, 520, 580),
    prose("As Figure 2 shows, the loss falls quickly in the first steps of training for all sizes.", 600, 640),
  ];
  const found = findCaptions([page], [PAGE]);

  it("finds figure and table captions but not in-text references", () => {
    expect(found.map((f) => f.label)).toEqual(["Figure 2", "Table 1"]);
  });

  it("puts a figure above its caption, up to the prose before it", () => {
    expect(found[0].box!.top).toBeGreaterThan(120);
    expect(found[0].box!.bottom).toBeLessThan(330);
  });

  it("puts a table below its caption, down to the prose after it", () => {
    expect(found[1].box!.top).toBeGreaterThan(412);
    expect(found[1].box!.bottom).toBeLessThan(520);
  });

  it("looks below a figure caption when nothing is above it", () => {
    const top: Block[] = [prose("Figure 1: Overview of the whole pipeline.", 72, 90), prose(LONG, 300, 340)];
    const box = captionRegion(top, top[0], "figure", PAGE);
    expect(box?.top).toBeGreaterThan(90);
    expect(box?.bottom).toBeLessThan(300);
  });
});

describe("findEquations", () => {
  it("keeps numbered equations with their number and page", () => {
    const eq = (text: string, top: number): Block => ({ kind: "equation", text, box: { left: 150, right: 450, top, bottom: top + 20 } });
    const found = findEquations([[eq("L = \u2211 x_i (1)", 100), eq("x", 200)], [eq("y = W x + b (2.3)", 50)]]);
    expect(found.map((e) => [e.number, e.page])).toEqual([
      ["1", 1],
      ["2.3", 2],
    ]);
  });

  it("falls back to substantial unnumbered equations", () => {
    const found = findEquations([[{ kind: "equation", text: "a = b + c \u2212 d \u00d7 e", box: { left: 150, right: 450, top: 10, bottom: 30 } }]]);
    expect(found[0].number).toBeNull();
  });
});

describe("trimToInk", () => {
  it("shrinks a region to its dark pixels", () => {
    const width = 20;
    const pixels = new Uint8ClampedArray(width * 20 * 4).fill(255);
    for (const [x, y] of [
      [5, 6],
      [9, 12],
    ]) {
      const i = (y * width + x) * 4;
      pixels[i] = pixels[i + 1] = pixels[i + 2] = 0;
    }
    expect(trimToInk(pixels, width, { x: 0, y: 0, w: 20, h: 20 }, 1)).toEqual({ x: 4, y: 5, w: 7, h: 9 });
  });
});

describe("equations written with words", () => {
  it("takes a short numbered line with an equals sign", () => {
    const block: Block = { kind: "paragraph", text: "Attn(Q, K, V) = softmax(QK / d) V (1)", box: { left: 80, right: 300, top: 10, bottom: 24 } };
    expect(findEquations([[block]])[0].number).toBe("1");
  });
});

describe("captions read as one block", () => {
  it("keeps only the first caption's text", () => {
    const page: Block[] = [
      prose(LONG, 72, 120),
      prose("Figure 2: Peak memory for a document. Table 1: Accuracy on the test set.", 330, 350),
    ];
    expect(findCaptions([page], [PAGE])[0].caption).toBe("Figure 2: Peak memory for a document.");
  });
});

describe("captions the first pass missed (QA on Attention Is All You Need)", () => {
  const block = (text: string, left: number, right: number, top: number, bottom: number, kind: Block["kind"] = "paragraph"): Block => ({
    kind,
    text,
    box: { left, right, top, bottom },
  });
  const bodyPage = (top: number): Block[] => [
    prose(LONG, top, top + 40, 108, 504),
    prose(LONG, top + 60, top + 100, 108, 504),
    prose(LONG, 600, 700, 108, 504),
  ];

  it("finds a figure at the top of a page with no text above it, across a one-column page", () => {
    const page: Block[] = [block("Figure 1: The Transformer - model architecture.", 210, 402, 404, 414), ...bodyPage(436).slice(0, 2)];
    const [figure] = findCaptions([bodyPage(72), page, bodyPage(72)], [PAGE, PAGE, PAGE]);
    expect(figure.label).toBe("Figure 1");
    expect(figure.box?.top).toBeLessThan(100);
    expect(figure.box?.left).toBeLessThan(120);
    expect(figure.box?.right).toBeGreaterThan(490);
  });

  it("does not stop a table at a long header row", () => {
    const page: Block[] = [
      block("Table 1: Maximum path lengths, per-layer complexity and minimum number of sequential operations.", 108, 504, 71, 103),
      block("Complexity per Layer Sequential Maximum Path Length Operations", 240, 487, 116, 137),
      block("Self-Attention", 125, 182, 140, 150),
      block("3.5 Positional Encoding", 108, 215, 213, 223, "heading"),
      prose(LONG, 233, 314, 108, 505),
    ];
    const [table] = findCaptions([page], [PAGE]);
    expect(table.box?.bottom).toBeGreaterThan(200);
    expect(table.box?.bottom).toBeLessThan(213);
  });

  it("looks past labels inside a figure that read as headings", () => {
    const page: Block[] = [
      block("Input-Input Layer5", 108, 279, 100, 119, "heading"),
      block("Input-Input Layer5", 108, 281, 316, 336, "heading"),
      block("Figure 4: Two attention heads, also in layer 5 of 6, apparently involved in anaphora resolution.", 108, 505, 614, 646),
    ];
    const [figure] = findCaptions([bodyPage(72), page], [PAGE, PAGE]);
    expect(figure.box?.top).toBeLessThan(100);
  });

  it("lists a figure the text names but whose caption it can't read, and numbering gaps", () => {
    const pages: Block[][] = [
      [prose("The model is shown in Figure 1 and the results of the experiments are in Table 2 of this paper.", 72, 120)],
      [prose("Figure 3: Attention weights for the sentence in the example above.", 400, 420), prose(LONG, 100, 300)],
    ];
    const found = findCaptions(pages, [PAGE, PAGE]);
    const mention = found.find((e) => e.label === "Figure 1");
    expect(mention).toMatchObject({ source: "mention", page: 1, box: null });
    expect(missingLabels(found)).toEqual(["Figure 2", "Table 1"]);
  });
});

describe("toRawItems", () => {
  it("drops sideways text such as rotated figure labels", () => {
    const items = [
      { str: "upright", transform: [10, 0, 0, 10, 100, 700], width: 40, height: 10 },
      { str: "sideways", transform: [0, 10, -10, 0, 100, 500], width: 40, height: 10 },
    ];
    expect(toRawItems(items, 792).map((i) => i.str)).toEqual(["upright"]);
  });
});
