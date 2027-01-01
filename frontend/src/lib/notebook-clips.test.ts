import { describe, expect, it, vi } from "vitest";

import type { ReaderNote } from "./api";
import { clipNodes, noteClip, noteToNodes, receiveClips, sendClip, type Clip } from "./notebook-clips";
import { TYPED_MATH, usedNotes } from "./notebook-schema";

const saved: ReaderNote = {
  id: "n1",
  kind: "margin",
  paper_id: "p1",
  page_number: 4,
  quote: "",
  text: "Is it learning?",
  color: null,
  tags: [],
  created_at: "",
  updated_at: "",
};

describe("clipNodes", () => {
  it("keeps a margin note as the reader's words, citing its page before the full stop", () => {
    const [paragraph] = clipNodes(noteClip(saved, null));
    expect(paragraph.content).toMatchObject([
      { type: "text", text: "Is it learning " },
      { type: "citation", attrs: { paperId: "p1", page: 4, noteId: "n1", noteKind: "margin" } },
      { type: "text", text: "?" },
    ]);
  });

  it("puts in a part of another notebook as it stands there", () => {
    const content = [{ type: "paragraph", content: [{ type: "text", text: "Two agree " }, { type: "citation", attrs: { paperId: "p1", page: 4 } }] }];
    expect(clipNodes({ type: "writing", text: "Two agree", content })).toEqual(content);
  });

  it("keeps a highlight's exact words and place, with the note on it below", () => {
    const nodes = clipNodes(noteClip({ ...saved, kind: "highlight", quote: "the exact words", color: "pink", text: "My **own** view" }, null));
    expect(nodes[0]).toMatchObject({ type: "passage", attrs: { paperId: "p1", page: 4, quote: "the exact words", color: "pink", noteId: "n1" } });
    expect(nodes[0].attrs).not.toHaveProperty("note");
    expect(nodes[1].content).toEqual([
      { type: "text", text: "My " },
      { type: "text", text: "own", marks: [{ type: "bold" }] },
      { type: "text", text: " view" },
    ]);
    expect([...usedNotes({ type: "doc", content: nodes })]).toEqual(["n1"]);
  });
});

describe("noteToNodes", () => {
  it("reads lists, equations and links to papers", () => {
    const nodes = noteToNodes("Two things:\n- $x^2$\n- see [[Zebras#3]]\n\n$$\ny\n$$", [{ id: "p9", title: "Zebras" }]);
    expect(nodes.map(({ type }) => type)).toEqual(["paragraph", "bulletList", "blockMath"]);
    expect(JSON.stringify(nodes[1])).toContain('"latex":"x^2"');
    expect(JSON.stringify(nodes[1])).toContain('"paperId":"p9"');
  });
});

describe("clips sent with a button", () => {
  it("wait for the notebook that is being opened", () => {
    const clip: Clip = { type: "citation", paperId: "p1" };
    const receive = vi.fn();
    sendClip(clip);
    const stop = receiveClips(receive);
    expect(receive).toHaveBeenCalledExactlyOnceWith(clip);
    sendClip(clip);
    expect(receive).toHaveBeenCalledTimes(2);
    stop();
  });
});

describe("an equation typed between dollar signs", () => {
  it("is not taken for an amount of money", () => {
    expect(TYPED_MATH.exec("so $x^2$")?.[2]).toBe("x^2");
    expect(TYPED_MATH.test("from $5 to $")).toBe(false);
    expect(TYPED_MATH.test("US$5$")).toBe(false);
  });
});
