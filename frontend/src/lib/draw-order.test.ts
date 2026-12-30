import { expect, test, vi } from "vitest";

import { afterFirstPage, afterPagesInView, drawFirst, drawOn, pauseDrawing } from "./draw-order";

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

test("reading a paper's text waits for its first page, but not for good", async () => {
  vi.useFakeTimers();
  const read = vi.fn();
  void afterFirstPage().then(read);
  const drawn = drawFirst();
  await vi.advanceTimersByTimeAsync(500);
  expect(read).not.toHaveBeenCalled();
  drawn();
  await vi.advanceTimersByTimeAsync(0);
  expect(read).toHaveBeenCalledTimes(1);

  void afterFirstPage().then(read);
  await vi.advanceTimersByTimeAsync(3000);
  expect(read).toHaveBeenCalledTimes(2);
  vi.useRealTimers();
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
