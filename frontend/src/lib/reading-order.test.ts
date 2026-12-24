import { expect, test } from "vitest";

import { placeByYear } from "./reading-order";

const paper = (title: string, year: number | null) => ({ title, year });
const titles = (papers: Array<{ title: string }>) => papers.map((p) => p.title).join(" ");

test("an added paper goes before the first later one, and the order is otherwise kept", () => {
  const order = [paper("a", 2017), paper("b", 2020), paper("c", 2019), paper("d", 2023)];
  expect(titles(placeByYear(order, [paper("x", 2019)]))).toBe("a x b c d");
  expect(titles(placeByYear(order, [paper("x", 2024), paper("y", null)]))).toBe("a b c d x y");
  expect(titles(placeByYear(order, [paper("x", 2010), paper("y", 2011)]))).toBe("x y a b c d");
  expect(titles(placeByYear([], [paper("x", 2010)]))).toBe("x");
});
