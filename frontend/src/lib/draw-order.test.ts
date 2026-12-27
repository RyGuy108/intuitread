import { expect, test, vi } from "vitest";

import { afterPagesInView, drawFirst, drawOn, pauseDrawing } from "./draw-order";

const moment = () => new Promise((go) => setTimeout(go, 5));

test("other pages wait for every page in view", async () => {
  const order: string[] = [];
  void afterPagesInView().then(() => order.push("next page"));
  const first = drawFirst(); // starts after the wait was asked for
  const second = drawFirst();
  await moment();
  first();
  first(); // counted once
  await moment();
  expect(order).toEqual([]);
  second();
  await moment();
  expect(order).toEqual(["next page"]);
});

test("nothing in view is being drawn", async () => {
  await expect(afterPagesInView()).resolves.toBeUndefined();
});

test("drawing waits while the reader leaves, and goes on if they stay", () => {
  vi.useFakeTimers();
  const next = vi.fn();
  drawOn(next);
  expect(next).toHaveBeenCalledTimes(1);
  pauseDrawing();
  drawOn(next);
  vi.advanceTimersByTime(900);
  expect(next).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(200);
  expect(next).toHaveBeenCalledTimes(2);
  vi.useRealTimers();
});
