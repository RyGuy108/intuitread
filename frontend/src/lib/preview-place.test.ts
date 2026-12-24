import { describe, expect, it } from "vitest";

import { placePreview } from "./preview-place";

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
