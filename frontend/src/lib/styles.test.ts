import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";

// A rule left open (easy to do when two branches both add to the end of the stylesheet) makes
// the browser drop every rule after it without any error.
test("every rule in globals.css is closed before the next one starts", () => {
  const css = readFileSync(resolve(__dirname, "../app/globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  let depth = 0;
  css.split("\n").forEach((line, index) => {
    depth += (line.match(/{/g) ?? []).length - (line.match(/}/g) ?? []).length;
    expect(depth, `line ${index + 1}`).toBeGreaterThanOrEqual(0);
    expect(depth, `line ${index + 1}`).toBeLessThanOrEqual(2);
  });
  expect(depth).toBe(0);
});
