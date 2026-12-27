import { expect, it } from "vitest";

import { worthLookingUp } from "./passages-first";

it("waits until a question says something", () => {
  expect(worthLookingUp("")).toBe(false);
  expect(worthLookingUp("What is")).toBe(false);
  expect(worthLookingUp("What is β?")).toBe(false);
  expect(worthLookingUp("learning rate used")).toBe(true);
  expect(worthLookingUp("¿Qué método usan?")).toBe(true);
});
