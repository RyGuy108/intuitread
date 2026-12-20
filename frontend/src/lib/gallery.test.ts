import { describe, expect, it } from "vitest";

import { captionRegion, findCaptions, findEquations, trimToInk } from "./gallery";
import type { Block } from "./structure";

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
    expect(found[0].box.top).toBeGreaterThan(120);
    expect(found[0].box.bottom).toBeLessThan(330);
  });

  it("puts a table below its caption, down to the prose after it", () => {
    expect(found[1].box.top).toBeGreaterThan(412);
    expect(found[1].box.bottom).toBeLessThan(520);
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
