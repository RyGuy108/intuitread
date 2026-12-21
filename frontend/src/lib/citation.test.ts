import { describe, expect, it } from "vitest";

import { apa, bibtex, citeKey, isConference } from "./citation";

const attention = {
  title: "Attention Is All You Need",
  authors: ["Ashish Vaswani", "Noam Shazeer", "Niki Parmar"],
  year: 2017,
  venue: "NeurIPS",
  doi: null,
  arxiv_id: "1706.03762",
  source_url: null,
};

describe("citeKey", () => {
  it("joins surname, year and the first real title word", () => {
    expect(citeKey(attention)).toBe("vaswani2017attention");
    expect(citeKey({ ...attention, title: "The Ölberg Effect", authors: ["José Núñez"] })).toBe("nunez2017olberg");
  });
});

describe("bibtex", () => {
  it("writes a conference entry with the arXiv link", () => {
    const entry = bibtex(attention);
    expect(entry.startsWith("@inproceedings{vaswani2017attention,")).toBe(true);
    expect(entry).toContain("author = {Ashish Vaswani and Noam Shazeer and Niki Parmar}");
    expect(entry).toContain("booktitle = {NeurIPS}");
    expect(entry).toContain("url = {https://arxiv.org/abs/1706.03762}");
  });

  it("writes an arXiv preprint when there is no venue, and escapes LaTeX characters", () => {
    const entry = bibtex({ ...attention, venue: null, title: "Q&A at 100% scale" });
    expect(entry.startsWith("@article{")).toBe(true);
    expect(entry).toContain("eprint = {1706.03762}");
    expect(entry).toContain("title = {{Q\\&A at 100\\% scale}}");
  });
});

describe("isConference", () => {
  it("tells conferences from journals", () => {
    for (const venue of ["NeurIPS", "Proceedings of the 34th ICML", "International Conference on Learning Representations"])
      expect(isConference(venue)).toBe(true);
    for (const venue of ["Nature", "Quantum 2, 79 (2018)", "IEEE Transactions on Robotics", "Proceedings of the National Academy of Sciences"])
      expect(isConference(venue)).toBe(false);
  });

  it("writes a journal paper as an article", () => {
    const entry = bibtex({ ...attention, venue: "Nature" });
    expect(entry.startsWith("@article{")).toBe(true);
    expect(entry).toContain("journal = {Nature}");
  });
});

describe("apa", () => {
  it("lists authors by surname and initials", () => {
    expect(apa(attention)).toBe(
      "Vaswani, A., Shazeer, N., & Parmar, N. (2017). Attention Is All You Need. NeurIPS. https://arxiv.org/abs/1706.03762",
    );
  });

  it("copes with no authors, year or venue", () => {
    expect(apa({ ...attention, authors: [], year: null, venue: null, arxiv_id: null })).toBe(
      "(n.d.). Attention Is All You Need.",
    );
  });
});
