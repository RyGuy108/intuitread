import { describe, expect, it } from "vitest";

import type { Usage } from "./api";
import { parseBudget } from "./credit-budget";
import { amount, amountLeft, dollars, everyDay, inCredits, meterOf, monthNames, percentLeft } from "./credit-text";
import { gained } from "./credits";

const own: Usage = {
  papers: 1,
  people: 1,
  team_keys: false,
  used: 28,
  usd_per_credit: 0.01,
  plan: null,
  papers_included: null,
  included: null,
  extra: 0,
  left: null,
  renews_at: null,
  trial: false,
};
const plus: Usage = { ...own, plan: "Plus", papers_included: 30, included: 525, left: 497, usd_per_credit: null };

describe("credits", () => {
  it("writes tenths only where they matter", () => {
    expect([0, 0.04, 0.4, 1, 3.72, 9.96, 13.4, 3063].map(amount)).toEqual(["0", "under 0.1", "0.4", "1", "3.7", "10", "13", "3,063"]);
    expect([1, 2].map(inCredits)).toEqual(["1 credit", "2 credits"]);
    expect([0, 0.0004, 0.0146, 0.5, 1.234].map(dollars)).toEqual(["$0.000", "under $0.001", "$0.015", "$0.500", "$1.23"]);
  });

  it("rounds what is left down", () => {
    expect([0, 0.04, 3.79, 9.99, 10.9, 1154.9].map(amountLeft)).toEqual(["0", "0", "3.7", "9.9", "10", "1,154"]);
  });

  it("says how much of a plan is left, and when that is little or nothing", () => {
    expect(meterOf(plus, null)).toMatchObject({ number: "94%", words: "left", state: "fine" });
    expect(meterOf({ ...plus, left: 104 }, null).state).toBe("low");
    expect(meterOf({ ...plus, left: 0 }, null)).toMatchObject({ share: 0, state: "out" });
    expect(meterOf({ ...plus, extra: 525, left: 525 }, null).share).toBe(0.5);
  });

  it("rounds the percentage left down, but not to nothing while some is left", () => {
    expect([1, 0.999, 0.29, 0.01, 0.004, 0].map(percentLeft)).toEqual(["100%", "99%", "29%", "1%", "Under 1%", "0%"]);
  });

  it("counts up where nothing is limited, or says how much of a budget is left", () => {
    expect(meterOf(own, null)).toEqual({ number: "28", words: "credits used", share: null, state: "fine" });
    expect(meterOf(own, 100)).toEqual({ number: "72%", words: "left", share: 0.72, state: "fine" });
    expect([35, 28, 10].map((budget) => meterOf(own, budget).state)).toEqual(["low", "out", "out"]);
  });

  it("shows what was just used, but not a new month or a teammate's use", () => {
    expect(gained({ ...own, used: 24.3 }, own)).toBe(3.7);
    expect(gained(null, own)).toBe(0);
    expect(gained({ ...own, used: 90 }, own)).toBe(0);
    expect(gained({ ...plus, used: 1, people: 3 }, { ...plus, people: 3 })).toBe(0);
  });

  it("has every day of the month so far", () => {
    const days = everyDay([{ day: "2026-12-02", credits: 4 }], "2026-12-01", "2026-12-04");
    expect(days.map((one) => [one.day.slice(8), one.credits])).toEqual([["01", 0], ["02", 4], ["03", 0], ["04", 0]]);
    // The month turns in UTC, so it can still be the day before for the reader.
    expect(everyDay([], "2027-01-01", "2026-12-31")).toHaveLength(1);
  });

  it("takes a whole number as a budget", () => {
    expect(["300", " 1,500 ", "", "0", "3.5", "many"].map(parseBudget)).toEqual([300, 1500, null, null, null, null]);
  });

  it("names months by their dates when they do not start on the 1st", () => {
    expect(monthNames(["2027-02-01", "2027-01-01"])).toEqual(["February", "January"]);
    expect(monthNames(["2027-02-28", "2027-01-31", "2026-12-31"])).toEqual(["Since Feb 28", "Jan 31 to Feb 28", "Dec 31 to Jan 31"]);
  });
});
