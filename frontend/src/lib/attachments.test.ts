import { describe, expect, it } from "vitest";

import { clipText, isSupported } from "./attachments";

describe("attachments", () => {
  it("accepts PDFs and text files only", () => {
    expect(isSupported(new File(["x"], "draft.pdf", { type: "application/pdf" }))).toBe(true);
    expect(isSupported(new File(["x"], "notes.md"))).toBe(true);
    expect(isSupported(new File(["x"], "refs.bib"))).toBe(true);
    expect(isSupported(new File(["x"], "photo.png", { type: "image/png" }))).toBe(false);
    expect(isSupported(new File(["x"], "slides.pptx"))).toBe(false);
  });

  it("squashes blank space and says when it cuts", () => {
    expect(clipText("a   b\n\n\n\nc")).toBe("a b\n\nc");
    const long = clipText("word ".repeat(100), 120);
    expect(long.length).toBe(120);
    expect(long.endsWith("[… the rest of this file was cut to fit]")).toBe(true);
  });
});
