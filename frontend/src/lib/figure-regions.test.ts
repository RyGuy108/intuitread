import { describe, expect, it } from "vitest";

import { PDF_FILES, earlyScript } from "./early";
import { findCaptions } from "./gallery";
import type { Box } from "./geometry";
import { findRules } from "./regions";
import { toRawItems, type Block } from "./structure";

const PAGE = { width: 612, height: 792 };
const box = (left: number, right: number, top: number, bottom: number): Box => ({ left, right, top, bottom });
const block = (text: string, left: number, right: number, top: number, bottom: number, kind: Block["kind"] = "paragraph"): Block => ({
  kind,
  text,
  box: box(left, right, top, bottom),
});
const LONG = "We train the model on a large corpus of documents and report accuracy on held-out data in every setting that we could find.";
const body = (top: number, bottom: number, left = 72, right = 540) => block(LONG, left, right, top, bottom);
const TEXT_PAGE = [body(72, 300), body(320, 500), body(520, 720)];

/** Where the caption's figure or table is on the second page, given what is drawn there. */
function regionOf(label: string, page: Block[], graphics: Box[]): Box | null {
  const entry = findCaptions([TEXT_PAGE, page, TEXT_PAGE], [PAGE, PAGE, PAGE]).find((e) => e.label === label);
  if (!entry?.refine) throw new Error(`${label} was not found`);
  return entry.refine(graphics);
}

describe("where a figure is, from what is drawn on its page", () => {
  it("does not take the numbers along an axis for a section heading", () => {
    const region = regionOf(
      "Figure 6",
      [
        body(72, 120),
        block("200 400 600 800 1000 Epoch", 100, 300, 280, 292, "heading"),
        block("(b) Kernelized Stein objective", 230, 380, 300, 310),
        block("Figure 6: Total variation distance for the two objectives.", 72, 540, 320, 340),
        body(360, 700),
      ],
      [box(100, 300, 140, 292), box(320, 520, 140, 292), box(230, 380, 300, 310)],
    );
    expect(region!.top).toBeGreaterThan(119);
    expect(region!.top).toBeLessThanOrEqual(140);
    expect(region!.bottom).toBeGreaterThanOrEqual(309);
    expect(region!.right).toBeGreaterThanOrEqual(520);
  });

  it("keeps sentences printed inside a frame", () => {
    const region = regionOf(
      "Figure 2",
      [body(72, 120), body(160, 260, 110, 500), block("Figure 2: The prompt given to the model.", 72, 540, 300, 312), body(340, 700)],
      [box(100, 510, 140, 290)],
    );
    expect(region!.top).toBeLessThanOrEqual(140);
  });

  it("splits two figures that share a row", () => {
    const page = [
      body(72, 120),
      block("Figure 3: Loss while training.", 80, 280, 300, 312),
      block("Figure 4: Accuracy while training.", 330, 530, 300, 312),
      body(340, 700),
    ];
    const drawn = [box(80, 280, 140, 290), box(330, 530, 140, 290)];
    expect(regionOf("Figure 3", page, drawn)!.right).toBeLessThan(330);
    expect(regionOf("Figure 4", page, drawn)!.left).toBeGreaterThan(280);
  });

  it("finds a figure beside its caption", () => {
    const region = regionOf(
      "Figure 5",
      [body(72, 120), block("Figure 5: Effect of the patch size on speed, for each of the models.", 400, 540, 200, 260), body(340, 700)],
      [box(80, 380, 140, 320)],
    );
    expect(region!.top).toBeLessThanOrEqual(140);
    expect(region!.bottom).toBeGreaterThanOrEqual(320);
    expect(region!.right).toBeLessThan(400);
  });

  it("says when nothing is drawn by a caption", () => {
    expect(regionOf("Figure 7", [body(72, 290), block("Figure 7: A picture left out of the file.", 72, 540, 300, 312), body(320, 700)], [])).toBeNull();
  });
});

describe("which captions count", () => {
  it("does not take a sentence that opens with a figure's number for its caption", () => {
    const page = [body(72, 120), block("Figure 2.1 shows the loss of the model as it trains on the corpus.", 72, 540, 300, 312), body(340, 700)];
    expect(findCaptions([page], [PAGE]).filter((e) => e.source === "caption")).toEqual([]);
  });
});

describe("findRules", () => {
  it("finds a thin line and not a short one", () => {
    const width = 200;
    const pixels = new Uint8ClampedArray(width * 40 * 4).fill(255);
    const draw = (from: number, to: number, y: number) => {
      for (let x = from; x < to; x += 1) pixels.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 3);
    };
    draw(20, 180, 10);
    draw(20, 50, 30);
    const rules = findRules(pixels, width, 40, 1, 60);
    expect(rules).toHaveLength(1);
    expect(rules[0].top).toBeGreaterThanOrEqual(9);
    expect(rules[0].bottom).toBeLessThanOrEqual(12);
  });
});

describe("pages stored sideways", () => {
  it("reads their text the way the page is shown", () => {
    // /Rotate 90 on a 612 by 792 page: shown 792 wide, and its text runs up the stored page.
    const [item] = toRawItems([{ str: "Table 4", transform: [0, 10, -10, 0, 100, 200], width: 40, height: 10 }], 612, [0, 1, 1, 0, 0, 0]);
    expect(item.str).toBe("Table 4");
  });
});

describe("pdf.js's own files", () => {
  it("are asked for from this app, also by the early script", () => {
    for (const url of Object.values(PDF_FILES)) expect(String(url)).toMatch(/^\/pdfjs\/|^true$/);
    expect(earlyScript("http://api.test")).toContain("/pdfjs/wasm/");
  });
});
