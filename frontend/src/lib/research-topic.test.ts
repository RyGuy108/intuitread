import { describe, expect, it } from "vitest";

import type { Folder } from "./api";
import { chosenTopic, folderQuestion, otherTopic, topicName, writtenQuestions } from "./research-topic";

const folder = (id: string, topic: string | null, parent_id: string | null = null) => ({ id, name: id, parent_id, topic }) as Folder;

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
    expect(chosenTopic(" Abstention ", true)).toBe("Abstention");
    expect(chosenTopic("  ", true)).toBeNull();
    expect(chosenTopic("", false)).toBe("");
  });
});

describe("research question", () => {
  const folders = [folder("thesis", "Why refuse?"), folder("methods", null, "thesis"), folder("off", "", "thesis"), folder("deep", null, "off"), folder("plain", null)];

  it("is the folder's own, or that of the nearest folder around it", () => {
    expect(folderQuestion(folders, "thesis")?.text).toBe("Why refuse?");
    expect(folderQuestion(folders, "methods")).toEqual({ text: "Why refuse?", folder: folders[0] });
    expect(folderQuestion([...folders, folder("own", "Which test?", "thesis")], "own")?.text).toBe("Which test?");
  });

  it("is missing when nobody wrote one, it was turned off, or there is no folder", () => {
    for (const id of ["plain", "off", "deep", "gone", null]) expect(folderQuestion(folders, id)).toBeNull();
  });

  it("is listed once, however many folders share it", () => {
    expect(writtenQuestions([...folders, folder("copy", "why refuse? ")]).map((q) => q.folder.id)).toEqual(["thesis"]);
  });
});
