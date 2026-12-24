import { expect, test } from "vitest";

import { percentDone, stepAt } from "./work-progress";

const STEPS = [
  { key: "reading", label: "Reading", seconds: 4 },
  { key: "writing", label: "Writing", seconds: 14 },
  { key: "checking", label: "Checking", seconds: 2 },
];

test("the bar only moves forward, through every step and long after the usual time", () => {
  let last = -1;
  for (let index = 0; index < STEPS.length; index++) {
    for (let since = 0; since < 120; since += 0.25) {
      const now = percentDone(STEPS, index, since);
      expect(now).toBeGreaterThanOrEqual(last);
      last = now;
    }
  }
  expect(last).toBe(99);
  expect(percentDone(STEPS, 0, 0)).toBe(0);
  expect(percentDone(STEPS, 1, 0)).toBe(20);
});

test("without word from the server the step follows the usual times", () => {
  expect(stepAt(STEPS, 1)).toEqual({ index: 0, since: 1 });
  expect(stepAt(STEPS, 5)).toEqual({ index: 1, since: 1 });
  expect(stepAt(STEPS, 300)).toEqual({ index: 2, since: 282 });
});
