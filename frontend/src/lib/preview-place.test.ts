import { describe, expect, it } from "vitest";

import { placeCard, placePreview } from "./preview-place";

const VIEW = { width: 1400, height: 900 };
const at = (left: number, top: number) => ({ left, right: left + 60, top, bottom: top + 14 });

describe("placePreview", () => {
  it("goes under the words at the picture's own size when it fits", () => {
    expect(placePreview(at(300, 200), { width: 500, height: 300 }, 100, VIEW)).toEqual({ left: 288, width: 524, top: 220, image: { width: 500, height: 300 } });
  });

  it("goes over the words when there is more room there", () => {
    const place = placePreview(at(300, 700), { width: 500, height: 300 }, 100, VIEW);
    expect(place.top).toBeUndefined();
    expect(place.bottom).toBe(206);
  });

  it("shrinks a tall picture to the room there is, keeping its shape", () => {
    const place = placePreview(at(300, 440), { width: 500, height: 1000 }, 100, VIEW);
    expect(place.image!.height).toBeLessThanOrEqual(330);
    expect(place.image!.width / place.image!.height).toBeCloseTo(0.5, 1);
  });

  it("stays inside the window", () => {
    const place = placePreview(at(1350, 200), { width: 600, height: 200 }, 100, VIEW);
    expect(place.left + place.width).toBeLessThanOrEqual(1388);
  });
});

it("a card opens under its word, or over it when there is more room there", () => {
  const view = { width: 1000, height: 800 };
  const word = (top: number, left = 500) => ({ left, right: left + 50, top, bottom: top + 20 });
  expect(placeCard(word(100), 380, view)).toEqual({ left: 488, width: 380, top: 126, maxHeight: 662 });
  expect(placeCard(word(700), 380, view)).toEqual({ left: 488, width: 380, bottom: 106, maxHeight: 682 });
  expect(placeCard(word(100, 950), 380, view).left).toBe(608);
  expect(placeCard(word(100, 5), 380, { width: 320, height: 800 })).toMatchObject({ left: 12, width: 296 });
});
