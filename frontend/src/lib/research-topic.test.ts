import { describe, expect, it } from "vitest";

import { chosenTopic, otherTopic, topicName } from "./research-topic";

describe("research topic", () => {
  it("is named by the folder's topic, or else by why the paper was saved", () => {
    expect(topicName({ topic: "Abstention", why: "baseline" })).toBe("Abstention");
    expect(topicName({ topic: "", why: "baseline" })).toBe("baseline");
  });

  it("notices when something was written for another topic", () => {
    const now = { topic: "Abstention", why: "" };
    expect(otherTopic(now, { ...now })).toBe(false);
    expect(otherTopic(undefined, null)).toBe(false);
    expect(otherTopic(undefined, now)).toBe(true);
    expect(otherTopic(now, null)).toBe(true);
    expect(otherTopic(now, { ...now, why: "baseline" })).toBe(true);
  });

  it("goes by the folder's name when left empty, and by nothing when turned off", () => {
    expect(chosenTopic(true, " Abstention ")).toBe("Abstention");
    expect(chosenTopic(true, "  ")).toBeNull();
    expect(chosenTopic(false, "Abstention")).toBe("");
  });
});
