import { expect, test } from "vitest";

import { canvasRatio, clampZoom, MAX_ZOOM, MIN_ZOOM, stepZoom, wheelFactor, zoomKey } from "./zoom";

test("the buttons go to the next stop, also from between two stops", () => {
  expect(stepZoom(1.2, 1)).toBe(1.4);
  expect(stepZoom(1.2, -1)).toBe(1);
  expect(stepZoom(1.27, 1)).toBe(1.4);
  expect(stepZoom(1.27, -1)).toBe(1.2);
  expect(stepZoom(MAX_ZOOM, 1)).toBe(MAX_ZOOM);
  expect(stepZoom(MIN_ZOOM, -1)).toBe(MIN_ZOOM);
});

test("spreading the fingers zooms in, and a mouse wheel notch does not jump", () => {
  expect(wheelFactor({ deltaY: -5, deltaMode: 0 })).toBeGreaterThan(1);
  expect(wheelFactor({ deltaY: 5, deltaMode: 0 })).toBeLessThan(1);
  expect(wheelFactor({ deltaY: -120, deltaMode: 0 })).toBeLessThan(1.25);
  expect(wheelFactor({ deltaY: -3, deltaMode: 1 })).toBeLessThan(1.25);
});

test("zoom stays within its limits", () => {
  expect(clampZoom(9)).toBe(MAX_ZOOM);
  expect(clampZoom(0.1)).toBe(MIN_ZOOM);
});

test("only Cmd or Ctrl makes a zoom key", () => {
  const key = (key: string, held = {}) => zoomKey({ key, metaKey: false, ctrlKey: false, altKey: false, ...held });
  expect(key("=", { metaKey: true })).toBe("in");
  expect(key("-", { ctrlKey: true })).toBe("out");
  expect(key("0", { metaKey: true })).toBe("fit");
  expect(key("=")).toBeNull();
  expect(key("b", { metaKey: true })).toBeNull();
});

test("a large page is drawn within the canvas limit", () => {
  expect(canvasRatio(734, 950, 2)).toBe(2);
  const ratio = canvasRatio(2448, 3168, 2);
  expect(2448 * ratio * 3168 * ratio).toBeLessThanOrEqual(2 ** 24 + 1);
});
