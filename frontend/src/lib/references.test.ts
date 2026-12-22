import { describe, expect, it } from "vitest";

import {
  entryAt,
  findMarkers,
  firstSurname,
  linksFromAnnotations,
  linksFromText,
  looksLikeReference,
  offsetX,
  parseReferences,
  toLines,
  type TextLine,
} from "./references";

/** Lines set one under another, 12 units apart, as a page of text would be. */
function page(rows: Array<string | [string, number] | null>, top = 100): TextLine[] {
  const lines: TextLine[] = [];
  let y = top;
  for (const row of rows) {
    if (row === null) {
      y += 14; // a wider gap
      continue;
    }
    const [text, left] = typeof row === "string" ? [row, 72] : row;
    lines.push({ text, left, right: left + text.length * 5, top: y, bottom: y + 10, height: 10 });
    y += 12;
  }
  return lines;
}

describe("firstSurname", () => {
  it.each([
    ["[3] Ashish Vaswani, Noam Shazeer, and Niki Parmar. Attention is all you need. 2017.", "vaswani"],
    ["Kingma, Diederik P. and Ba, Jimmy. Adam: A method for stochastic optimization. 2014.", "kingma"],
    ["L. M. Adleman (1994), Algorithmic number theory, in Proceedings of the 35th Symposium", "adleman"],
    ["K. He, X. Zhang, S. Ren, and J. Sun. Deep residual learning. In CVPR, 2016.", "he"],
    ["12. D. E. Rumelhart, G. E. Hinton, R. J. Williams, Nature 323, 533 (1986).", "rumelhart"],
    ["Yann LeCun. Generalization and network design strategies. Technical report, 1989.", "lecun"],
    ["[Vas17] Müller, K.-R. and Schölkopf, B. Kernel methods. 2001.", "muller"],
    ["van den Oord, A., Dieleman, S. WaveNet. 2016.", "oord"],
  ])("%s", (entry, surname) => {
    expect(firstSurname(entry)).toBe(surname);
  });
});

describe("parseReferences", () => {
  it("splits a numbered list and keeps wrapped lines with their entry", () => {
    const body = page(["1 Introduction", "Recurrent models [1, 2] are common."]);
    const refs = page([
      "References",
      "[1] Sepp Hochreiter and Jürgen Schmidhuber. Long short-term memory. Neural computa-",
      ["tion, 9(8):1735–1780, 1997.", 88],
      "[2] Kyunghyun Cho et al. Learning phrase representations. In EMNLP,",
      ["2014. Proceedings of the conference.", 88],
      "[3] A. Graves. Generating sequences with recurrent neural networks. arXiv:1308.0850, 2013.",
    ]);
    const list = parseReferences([body, refs], [612, 612]);
    expect(list.start).toEqual({ page: 2, index: 1 });
    expect(list.entries.map((entry) => entry.number)).toEqual([1, 2, 3]);
    expect(list.entries[0].text).toContain("Neural computation, 9(8)");
    // "2014." at the start of a wrapped line is not entry 2014.
    expect(list.entries[1].text).toContain("2014. Proceedings");
    expect(list.entries[0].page).toBe(2);
    expect(list.entries[0].box.bottom).toBeGreaterThan(list.entries[0].box.top + 15);
  });

  it("uses the last References heading and stops at an appendix", () => {
    const refs = page([
      "References",
      "Amari, Shun-Ichi. Natural gradient works efficiently in learning. Neural computation, 1998.",
      ["A continuation line of the first entry.", 84],
      "Duchi, John, Hazan, Elad, and Singer, Yoram. Adaptive subgradient methods. JMLR, 2011.",
      ["Another continuation line here.", 84],
      "Zinkevich, Martin. Online convex programming. In ICML, 2003.",
      null,
      "A Appendix",
      "Proofs of the theorems, which mention Kingma (2014) and other work at length.",
      "More appendix text that must not be read as a reference at all, 2015.",
    ]);
    const list = parseReferences([page(["References to earlier work are in Section 2."]), refs], [612, 612]);
    expect(list.entries.map((entry) => entry.surname)).toEqual(["amari", "duchi", "zinkevich"]);
    expect(list.entries[1].years).toEqual(["2011"]);
  });

  it("splits an unindented author-year list at the gaps between entries", () => {
    const refs = page([
      "REFERENCES",
      "Jacob Devlin, Ming-Wei Chang, Kenton Lee, and Kristina Toutanova. 2019. BERT: Pre-training",
      "of deep bidirectional transformers. In NAACL.",
      null,
      "Matthew Peters, Mark Neumann, and Mohit Iyyer. 2018. Deep contextualized word",
      "representations. In NAACL.",
      null,
      "Alec Radford. 2018. Improving language understanding with unsupervised learning.",
    ]);
    const list = parseReferences([refs], [612]);
    expect(list.entries.map((entry) => entry.surname)).toEqual(["devlin", "peters", "radford"]);
  });

  it("reads a list keyed by letters", () => {
    const refs = page([
      "References",
      "[A] M.T.Anderson Scalar curvature and geometrization conjecture for three-manifolds. 1997.",
      "[B-Em] D.Bakry, M.Emery Diffusions hypercontractives. Seminaire de Probabilites XIX, 1985.",
      ["Lecture Notes in Math. 1123.", 100],
      "[Cao-C] H.-D. Cao, B.Chow Recent developments on the Ricci flow. Bull. AMS 36 (1999).",
    ]);
    const list = parseReferences([refs], [612]);
    expect(list.entries.map((entry) => entry.label)).toEqual(["A", "B-Em", "Cao-C"]);
    const markers = findMarkers("as shown in [B-Em, Cao-C] and by Anderson [A], but not [x]", list.entries);
    expect(markers.map((marker) => marker.entry)).toEqual([1, 2, 0]);
  });

  it("finds a numbered list that has no heading", () => {
    const last = page([
      "of the detectors and for the support of the funding agencies.",
      null,
      "[1] A. Einstein, Sitzungsber. K. Preuss. Akad. Wiss. 1, 688 (1916).",
      "[2] A. Einstein, Sitzungsber. K. Preuss. Akad. Wiss. 1, 154 (1918).",
      "[3] P. R. Saulson, Gen. Relativ. Gravit. 43, 3289 (2011).",
    ]);
    const list = parseReferences([page(["We report [1] a signal."]), last], [612, 612]);
    expect(list.entries.map((entry) => entry.number)).toEqual([1, 2, 3]);
    expect(list.start).toEqual({ page: 2, index: 1 });
  });

  it("leaves running heads out of the entries", () => {
    const head: TextLine = { text: "Published as a conference paper at ICLR 2015", left: 72, right: 300, top: 40, bottom: 50, height: 10 };
    const body = [1, 2, 3].map(() => [head, ...page(["Some body text that goes on."])]);
    const refs = [
      head,
      ...page(["References", "Amari, Shun-Ichi. Natural gradient works efficiently in learning. 1998."]),
    ];
    const more = [head, ...page(["Duchi, John and Singer, Yoram. Adaptive subgradient methods. JMLR, 2011."])];
    const list = parseReferences([...body, refs, more], Array(5).fill(612));
    expect(list.entries.map((entry) => entry.surname)).toEqual(["amari", "duchi"]);
    expect(list.entries.every((entry) => !entry.text.includes("ICLR 2015"))).toBe(true);
  });

  it("returns nothing when the paper has no list", () => {
    expect(parseReferences([page(["Just a note.", "Nothing else."])], [612]).entries).toEqual([]);
  });
});

describe("findMarkers", () => {
  const numbered = parseReferences(
    [
      page([
        "References",
        "[1] A. One. First paper. 2001.",
        "[2] B. Two. Second paper. 2002.",
        "[3] C. Three. Third paper. 2003.",
        "[4] D. Four. Fourth paper. 2004.",
      ]),
    ],
    [612],
  ).entries;

  it("finds each number of a bracketed citation", () => {
    const text = "as shown before [1], and later [2, 4] and [3–4]; see x[i] and [12] and [Fig. 2].";
    const markers = findMarkers(text, numbered);
    expect(markers.map((marker) => text.slice(marker.start, marker.end))).toEqual(["1", "2", "4", "3", "4"]);
    expect(markers.map((marker) => marker.entry)).toEqual([0, 1, 3, 2, 3]);
  });

  const named = parseReferences(
    [
      page([
        "References",
        "Kingma, Diederik and Ba, Jimmy. Adam: A method for stochastic optimization. 2014.",
        "Kingma, Diederik and Welling, Max. Auto-encoding variational Bayes. 2014.",
        "Duchi, John, Hazan, Elad, and Singer, Yoram. Adaptive subgradient methods. JMLR, 2011.",
      ]),
    ],
    [612],
  ).entries;

  it("matches author-year citations to the entry with that author and year", () => {
    const text = "AdaGrad (Duchi et al., 2011) and VAEs by Kingma & Welling (2014); cf. Smith (2011), Duchi et al. (1999).";
    const markers = findMarkers(text, named);
    expect(markers.map((marker) => text.slice(marker.start, marker.end))).toEqual(["Duchi et al., 2011", "Kingma & Welling (2014"]);
    expect(markers.map((marker) => marker.entry)).toEqual([2, 1]);
  });
});

describe("entryAt", () => {
  const lines = page([
    "[21] E. Takimoto and M. Warmuth. Path kernels and multiplicative updates. In",
    ["Proceedings of COLT, 2002.", 89],
    null,
    "[22] M. Zinkevich. Online convex programming. In Proceedings of the",
    ["Twentieth International Conference on Machine Learning, 2003.", 89],
  ]);

  it("takes the entry whose first line the link lands on", () => {
    const found = entryAt(lines, { page: 1, left: 72, top: 99 }, 612);
    expect(found?.text).toBe("[21] E. Takimoto and M. Warmuth. Path kernels and multiplicative updates. In Proceedings of COLT, 2002.");
    expect(found?.box.top).toBe(100);
    expect(found?.box.bottom).toBe(122);
  });

  it("takes the next entry when the link lands just above it", () => {
    // Some PDFs put the target a line above the entry, inside the last line of the one before.
    const found = entryAt(lines, { page: 1, left: 0, top: 121 }, 612);
    expect(found?.text.startsWith("[22] M. Zinkevich")).toBe(true);
    expect(found?.text.endsWith("2003.")).toBe(true);
  });

  it("takes one entry of an author-year list with a hanging indent", () => {
    const list = page([
      ["Matthee J., Naidu R. P., Brammer G., et al., 2024, ApJ, 963, 129", 320],
      ["Kocevski D. D., Onoue M., Inayoshi K., et al., 2023, ApJ, 954,", 320],
      ["L4", 330],
      ["Pacucci F., Nguyen B., Carniani S., Maiolino R., Fan X., 2023,", 320],
      ["ApJ, 957, L3", 330],
    ]);
    const found = entryAt(list, { page: 1, left: 320, top: 111 }, 612);
    expect(found?.text).toBe("Kocevski D. D., Onoue M., Inayoshi K., et al., 2023, ApJ, 954, L4");
    // Landing on the tail of the entry above still gives the entry that starts below it.
    expect(entryAt(list, { page: 1, left: 320, top: 126 }, 612)?.text.startsWith("Pacucci")).toBe(true);
  });

  it("gives nothing where there is no text", () => {
    expect(entryAt(lines, { page: 1, left: 72, top: 600 }, 612)).toBeNull();
  });
});

describe("links", () => {
  it("tells citation links from the rest by the name of their target", () => {
    const toPoint = (x: number, y: number) => [x, 792 - y];
    const links = linksFromAnnotations(
      [
        { subtype: "Link", rect: [100, 700, 110, 710], dest: "cite.vaswani2017" },
        { subtype: "Link", rect: [100, 600, 110, 610], dest: "section.3" },
        { subtype: "Link", rect: [100, 500, 200, 510], url: "https://arxiv.org/abs/1706.03762" },
        { subtype: "Link", rect: [100, 400, 200, 410], url: "javascript:alert(1)" },
        { subtype: "Widget", rect: [0, 0, 10, 10] },
      ],
      toPoint,
      612,
      792,
    );
    expect(links.map((link) => link.citation)).toEqual([true, false, false]);
    expect(links[2].url).toBe("https://arxiv.org/abs/1706.03762");
    expect(links[0].rect.y).toBeCloseTo(82 / 792);
    expect(links[0].rect.h).toBeCloseTo(10 / 792);
  });

  it("places a citation found in the text", () => {
    const lines = toLines([
      { str: "Recurrent models ", left: 72, top: 100, width: 85, height: 10 },
      { str: "[1, 2]", left: 157, top: 100, width: 30, height: 10 },
      { str: " are common.", left: 187, top: 100, width: 60, height: 10 },
    ]);
    expect(lines).toHaveLength(1);
    expect(lines[0].text).toBe("Recurrent models [1, 2] are common.");
    expect(offsetX(lines[0], 18)).toBeCloseTo(162);
    const entries = parseReferences(
      [page(["References", "[1] A. One. First paper. 2001.", "[2] B. Two. Second paper. 2002."])],
      [612],
    ).entries;
    const links = linksFromText(lines, entries, { width: 612, height: 792 });
    expect(links.map((link) => link.entry)).toEqual([0, 1]);
    expect(links[0].rect.x * 612).toBeCloseTo(161);
    expect(links[1].rect.x * 612).toBeGreaterThan(170);
  });
});

describe("looksLikeReference", () => {
  it("accepts entries and rejects headings and captions without a year", () => {
    expect(looksLikeReference("[13] Sepp Hochreiter and Jürgen Schmidhuber. Long short-term memory. 1997.")).toBe(true);
    expect(looksLikeReference("3.2 Attention")).toBe(false);
    expect(looksLikeReference("Figure 1: The Transformer model architecture, shown in full.")).toBe(false);
  });
});
