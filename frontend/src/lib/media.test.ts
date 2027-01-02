import { describe, expect, it } from "vitest";

import type { MediaFile } from "./api";
import { findMedia, formatOf, nameOf, refusalOf, sizeOf } from "./media";

const file = (name: string, kind: MediaFile["kind"], caption = ""): MediaFile => ({ id: name, name, kind, caption, size: 1, folder_id: null, created_at: "2027-01-01T00:00:00Z" });
const ALL = [file("Talk.PPTX", "document", "Lab meeting"), file("plot.png", "picture"), file("interview.m4a", "audio")];

describe("media", () => {
  it("is found by its name and caption, and by kind", () => {
    expect(findMedia(ALL, "lab talk", null)).toEqual([ALL[0]]);
    expect(findMedia(ALL, "", "picture")).toEqual([ALL[1]]);
    expect(findMedia(ALL, "plot", "audio")).toEqual([]);
  });

  it("goes by its caption, its name, or what it is", () => {
    expect([nameOf(ALL[0]), nameOf(ALL[1]), nameOf(file("", "picture"))]).toEqual(["Lab meeting", "plot.png", "Picture"]);
    expect([formatOf(ALL[0]), formatOf(file("", "picture"))]).toEqual(["PPTX", "Picture"]);
    expect([sizeOf(12), sizeOf(34_500), sizeOf(2_340_000), sizeOf(120_000_000)]).toEqual(["12 bytes", "35 KB", "2.3 MB", "120 MB"]);
  });

  it("says why a file can't be added", () => {
    expect(refusalOf({ name: "paper.pdf", size: 1 })).toContain("under Papers");
    expect(refusalOf({ name: "run.exe", size: 1 })).toContain("can’t be added");
    expect(refusalOf({ name: "a.png", size: 11 * 1024 * 1024 })).toContain("10 MB");
    expect(refusalOf({ name: "a.mp4", size: 11 * 1024 * 1024 })).toBeNull();
  });
});
