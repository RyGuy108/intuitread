import { describe, expect, it } from "vitest";

import { calendarDay, authorLine, shortAuthors } from "./format";

describe("authorLine", () => {
  it.each([
    [["Ashish Vaswani", "Noam Shazeer", "Niki Parmar"], "Vaswani et al. · 2017"],
    [["Olmo van den Akker", "Yann Le Cun"], "van den Akker and Cun · 2017"],
    [["Le Cun, Yann"], "Le Cun · 2017"],
    [["{Open Science Collaboration}"], "Open Science Collaboration · 2017"],
    [[], "Unknown authors · 2017"],
  ])("%j", (authors, line) => {
    expect(authorLine(authors, 2017)).toBe(line);
  });
});

describe("shortAuthors", () => {
  it.each([
    [["Ashish Vaswani", "Noam Shazeer", "Niki Parmar"], "Vaswani et al."],
    [["Sepp Hochreiter", "Jürgen Schmidhuber"], "Hochreiter and Schmidhuber"],
    [[], "Unknown authors"],
  ])("%j", (authors, names) => {
    expect(shortAuthors(authors)).toBe(names);
  });
});

describe("calendarDay", () => {
  const now = new Date(2027, 0, 1, 9);
  it("goes by the calendar, not by 24 hours", () => {
    expect(calendarDay(new Date(2027, 0, 1, 1).toISOString(), now)).toBe("Today");
    expect(calendarDay(new Date(2026, 11, 31, 22).toISOString(), now)).toBe("Yesterday");
  });
  it("names the year only when it is long ago", () => {
    expect(calendarDay(new Date(2026, 11, 28).toISOString(), now)).toBe("Dec 28");
    expect(calendarDay(new Date(2026, 0, 5).toISOString(), now)).toBe("Jan 5, 2026");
  });
});
