import { expect, it } from "vitest";

import { clampSide } from "./side-width";

it("keeps a side between its narrowest and widest", () => {
  expect(clampSide("folders", 20)).toBe(180);
  expect(clampSide("folders", 300.4)).toBe(300);
  expect(clampSide("notebook", 5000)).toBe(760);
});
