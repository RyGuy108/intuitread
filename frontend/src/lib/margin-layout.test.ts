import { describe, expect, it } from "vitest";

import { layMargin, type MarginItem, type MarginPlan, type MarginRoom } from "./margin-layout";

const room: MarginRoom = { top: 28, bottom: 992, gap: 8, stack: 28 };
const at = (y: number, count: number, height = 76, name = "n"): MarginItem[] => Array.from({ length: count }, (_, i) => ({ id: `${name}${i + 1}`, y, height }));

/** Everything that is drawn, from the top. */
function drawn(items: MarginItem[], plan: MarginPlan, { stack } = room) {
  const heights = new Map(items.map((item) => [item.id, item.now ?? item.height]));
  return [
    ...[...plan.tops].map(([id, top]) => ({ id, top, bottom: top + heights.get(id)! })),
    ...plan.stacks.map(({ ids, top }) => ({ id: `stack of ${ids.length}`, top, bottom: top + stack })),
  ].sort((a, b) => a.top - b.top);
}
const overlaps = (boxes: Array<{ top: number; bottom: number }>) => boxes.some((box, i) => i > 0 && box.top < boxes[i - 1].bottom);

describe("the notes beside a page", () => {
  it("leaves a note at its spot, and under the heading at the very top", () => {
    expect(layMargin(at(400, 1), room).tops.get("n1")).toBe(400);
    expect(layMargin(at(0, 1), room).tops.get("n1")).toBe(28);
  });

  it("puts a few notes at one spot under each other", () => {
    const plan = layMargin(at(300, 5), room);
    expect(plan.stacks).toEqual([]);
    expect([...plan.tops.values()]).toEqual([300, 384, 468, 552, 636]);
  });

  it("moves notes at the end of the page up, so that they stay on it", () => {
    const plan = layMargin(at(950, 3), room);
    expect(plan.stacks).toEqual([]);
    expect(plan.bottom).toBe(992);
  });

  it("makes one stack of twenty notes at one spot, and leaves the others on the page as they are", () => {
    const plan = layMargin([...at(300, 20), ...at(700, 1, 76, "alone")], room);
    expect(plan.stacks).toEqual([{ ids: at(300, 20).map(({ id }) => id), top: 300, open: false }]);
    expect([...plan.tops]).toEqual([["alone1", 700]]);
  });

  it("stacks the crowded notes and not the long one they have no room beside", () => {
    const plan = layMargin([...at(400, 1, 800, "long"), ...at(940, 4)], room);
    expect(plan.stacks.map(({ ids }) => ids.length)).toEqual([4]);
    expect(plan.tops.has("long1")).toBe(true);
    expect(plan.bottom).toBeLessThanOrEqual(992);
  });

  it("opens a stack where it stands and only moves what is under it", () => {
    const items = [...at(100, 1, 76, "above"), ...at(300, 20), ...at(700, 1, 76, "below")];
    const plan = layMargin(items, room, new Set(["n7"]));
    expect(plan.stacks).toMatchObject([{ top: 300, open: true }]);
    expect(plan.tops.get("above1")).toBe(100);
    expect(plan.tops.get("n1")).toBe(336);
    expect(plan.tops.get("below1")).toBe(336 + 20 * 84);
    expect(plan.bottom).toBe(336 + 20 * 84 + 76);
    expect(overlaps(drawn(items, plan))).toBe(false);
  });

  it("keeps the other notes as they are while one is written", () => {
    const items = at(300, 5).map((item, i) => (i === 1 ? { ...item, now: 260 } : item));
    const plan = layMargin([...items, { id: "new", y: 120, height: 220, fresh: true }], room);
    expect(plan.stacks).toEqual([]);
    expect(plan.tops.get("new")).toBe(120);
    expect(plan.tops.get("n1")).toBe(348);
    expect(plan.tops.get("n3")).toBe(348 + 84 + 268);
  });

  it("never lets anything overlap or run past the page, whatever the notes", () => {
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let round = 0; round < 3000; round += 1) {
      const page: MarginRoom = { ...room, bottom: 380 + random() * 3000 };
      const spots = Array.from({ length: 1 + Math.floor(random() * 5) }, () => random() * page.bottom);
      const items: MarginItem[] = Array.from({ length: Math.floor(random() * 30) }, (_, i) => ({
        id: `n${i}`,
        y: random() < 0.6 ? spots[Math.floor(random() * spots.length)] : random() * page.bottom,
        height: Math.min(page.bottom - page.top, 50 + random() ** 4 * 1500),
      }));
      const rest = layMargin(items, page);
      expect(overlaps(drawn(items, rest))).toBe(false);
      if (items.length) expect(drawn(items, rest)[0].top).toBeGreaterThanOrEqual(page.top);
      expect(rest.bottom).toBeLessThanOrEqual(page.bottom + 0.01);
      const everywhere = [...rest.tops.keys(), ...rest.stacks.flatMap(({ ids }) => ids)].sort();
      expect(everywhere).toEqual(items.map(({ id }) => id).sort());

      const busy = items.map((item, i) => (i === 3 ? { ...item, now: item.height + 200 } : item));
      const written = [...busy, { id: "new", y: random() * page.bottom, height: 220, fresh: true }];
      const opened = layMargin(written, page, new Set(rest.stacks.length ? [rest.stacks[0].ids[0]] : []));
      expect(overlaps(drawn(written, opened))).toBe(false);
      expect(opened.stacks.filter(({ open }) => open)).toHaveLength(rest.stacks.length ? 1 : 0);
    }
  });
});
