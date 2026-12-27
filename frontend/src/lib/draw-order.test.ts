import { expect, test } from "vitest";

import { afterPagesInView, drawFirst } from "./draw-order";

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
