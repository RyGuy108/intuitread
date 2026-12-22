import { afterEach, expect, test, vi } from "vitest";

import { markTourSeen, placeCard, tourSeen } from "./tour";

const view = { width: 1280, height: 800 };
const card = { width: 320, height: 180 };

afterEach(() => vi.unstubAllGlobals());

test("the card goes beside a sidebar item", () => {
  expect(placeCard({ left: 10, top: 100, width: 210, height: 44 }, card, view)).toEqual({ left: 234, top: 100 });
});

test("the card goes under a control at the top right, inside the window", () => {
  expect(placeCard({ left: 1150, top: 12, width: 110, height: 32 }, card, view)).toEqual({ left: 948, top: 58 });
});

test("the card goes above a target at the bottom of a narrow window", () => {
  expect(placeCard({ left: 0, top: 700, width: 375, height: 60 }, card, { width: 375, height: 800 })).toEqual({ left: 27.5, top: 506 });
});

test("the card is centered without a target, and never starts off screen", () => {
  expect(placeCard(null, card, view)).toEqual({ left: 480, top: 310 });
  expect(placeCard(null, card, { width: 300, height: 150 })).toEqual({ left: 12, top: 12 });
});

test("each tour is remembered on its own", () => {
  const saved = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v) },
  });
  expect(tourSeen("library")).toBe(false);
  markTourSeen("library");
  expect(tourSeen("library")).toBe(true);
  expect(tourSeen("reader")).toBe(false);
});

test("blocked storage counts as seen", () => {
  const blocked = () => {
    throw new Error("blocked");
  };
  vi.stubGlobal("window", { localStorage: { getItem: blocked, setItem: blocked } });
  expect(() => markTourSeen("library")).not.toThrow();
  expect(tourSeen("library")).toBe(true);
});
