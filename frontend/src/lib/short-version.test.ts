import { describe, expect, it } from "vitest";

import { shortVersionSoFar, splitShortVersion } from "./short-version";

describe("short version", () => {
  it("splits at the heading, however the model marks it up", () => {
    for (const heading of ["## The longer version", "**The longer version**", "### The Longer Version:", "The longer version"])
      expect(splitShortVersion(`Big scores slow learning.\n\n${heading}\n\n**The setting**\n\nAttention…`)).toEqual({
        short: "Big scores slow learning.",
        rest: "**The setting**\n\nAttention…",
      });
  });

  it("shows an explanation without one whole", () => {
    const whole = "Scaling matters. The longer version of the model has 6 layers.\n\nMore.";
    expect(splitShortVersion(whole)).toEqual({ short: whole, rest: null });
    expect(splitShortVersion("## The longer version\n\nAll of it.").rest).toBeNull();
    expect(splitShortVersion("Short.\n\n## The longer version\n")).toEqual({ short: "Short.", rest: null });
  });

  it("holds the heading and the rest back while they are written", () => {
    expect(shortVersionSoFar("Big scores")).toEqual({ text: "Big scores", longer: false });
    expect(shortVersionSoFar("Short.\n\n## The lon")).toEqual({ text: "Short.", longer: false });
    expect(shortVersionSoFar("Short.\n\n## The setting")).toEqual({ text: "Short.\n\n## The setting", longer: false });
    expect(shortVersionSoFar("Short.\n\n## The longer version\n\nAtt")).toEqual({ text: "Short.", longer: true });
  });
});
