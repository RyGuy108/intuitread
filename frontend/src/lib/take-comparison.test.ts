import { afterEach, expect, test, vi } from "vitest";

import { client, type TakeComparison, type TakePoint } from "./api";
import { comparisons, longEnough } from "./take-comparison";

const point: TakePoint = { verdict: "missed", claim: "", text: "Why it works.", citations: [] };
const found: TakeComparison = { take: "Mine", level: "grad", points: [point], dropped: 0, created_at: "" };

afterEach(() => vi.restoreAllMocks());

test("a few words are too little to compare", () => {
  expect(longEnough("  It is fast. ")).toBe(false);
  expect(longEnough("It is fast because of caching.")).toBe(true);
});

test("a comparison goes on while no panel listens, and only one runs at a time", async () => {
  let finish: (found: TakeComparison) => void = () => {};
  const call = vi.spyOn(client, "compareTake").mockImplementation((_id, _take, _level, onPoints) => {
    onPoints([point]);
    return new Promise((resolve) => (finish = resolve));
  });
  const first = comparisons.compare("a", " Mine ", "grad");
  await comparisons.compare("a", "Mine", "grad");
  expect(call).toHaveBeenCalledTimes(1);
  expect(call.mock.calls[0][1]).toBe("Mine");
  expect(comparisons.get("a").writing).toEqual([point]);
  finish(found);
  await first;
  expect(comparisons.get("a")).toEqual({ found, writing: null, error: null });
});

test("a failure keeps the last comparison in view", async () => {
  vi.spyOn(client, "comparison").mockResolvedValue(found);
  vi.spyOn(client, "compareTake").mockRejectedValue(new Error("rate limited"));
  await comparisons.load("b");
  await comparisons.compare("b", "Mine", "grad");
  expect(comparisons.get("b")).toEqual({ found, writing: null, error: "rate limited" });
});
