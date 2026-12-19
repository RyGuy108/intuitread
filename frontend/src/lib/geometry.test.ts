import { describe, expect, it } from "vitest";

import { paragraphAt, textInside, toPageRects, type TextBox } from "./geometry";

const page = { left: 100, top: 50, right: 700, bottom: 850 };

describe("toPageRects", () => {
  it("merges fragments on the same line and normalizes to the page", () => {
    const rects = toPageRects(
      [
        { left: 160, top: 130, right: 300, bottom: 142 },
        { left: 301, top: 130, right: 400, bottom: 142 },
        { left: 160, top: 146, right: 250, bottom: 158 },
      ],
      page,
    );
    expect(rects).toEqual([
      { x: 0.1, y: 0.1, w: 0.4, h: 0.015 },
      { x: 0.1, y: 0.12, w: 0.15, h: 0.015 },
    ]);
  });
});

function line(text: string, left: number, top: number, right: number): TextBox {
  return { text, left, top, right, bottom: top + 10 };
}

describe("paragraphAt", () => {
  // Two columns, each with two paragraphs separated by a blank line.
  const boxes: TextBox[] = [
    line("Left one first", 0, 0, 200),
    line("left one second", 0, 12, 200),
    line("Left two only", 0, 40, 200),
    line("Right one first", 260, 0, 460),
    line("right one sec-", 260, 12, 460),
    line("ond line", 260, 24, 460),
  ];

  it("returns the clicked paragraph within its column", () => {
    expect(paragraphAt(boxes, 50, 15)?.text).toBe("Left one first left one second");
    expect(paragraphAt(boxes, 50, 44)?.text).toBe("Left two only");
    expect(paragraphAt(boxes, 300, 5)?.text).toBe("Right one first right one second line");
  });

  it("splits paragraphs marked by an indent, with no gap between them", () => {
    const tight: TextBox[] = [
      line("First paragraph line one", 0, 0, 400),
      line("line two ends", 0, 12, 400),
      line("short.", 0, 24, 120),
      line("Second starts indented", 20, 36, 400),
      line("and keeps going", 0, 48, 400),
      line("to the end.", 0, 60, 250),
      line("Third one here.", 20, 72, 400),
    ];
    expect(paragraphAt(tight, 50, 52)?.text).toBe("Second starts indented and keeps going to the end.");
    expect(paragraphAt(tight, 50, 3)?.text).toBe("First paragraph line one line two ends short.");
    expect(paragraphAt(tight, 50, 75)?.text).toBe("Third one here.");
  });

    it("returns null when nothing is under the click", () => {
    expect(paragraphAt(boxes, 230, 100)).toBeNull();
  });

  it("collects text inside a snip region", () => {
    expect(textInside(boxes, { left: 250, top: -5, right: 470, bottom: 20 })).toBe(
      "Right one first right one sec-",
    );
  });
});
