import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import {
  citeKey,
  defaultCiteKey,
  entryType,
  isConference,
  latexCite,
  missingDetails,
  pageLocator,
  inListOrder,
  parseName,
  withUniqueKeys,
  printedPage,
  quoteWithCitation,
  sentenceCase,
  STYLES,
  toCsl,
  type CitablePaper,
} from "./citation";
import { loadFormatter, registerStyle, safeReferenceHtml, type Formatter } from "./citation-engine";

const blank = { doi: null, arxiv_id: null, source_url: null, venue: null, year: null };
const attention: CitablePaper = {
  ...blank,
  title: "Attention Is All You Need",
  authors: ["Ashish Vaswani", "Noam Shazeer", "Niki Parmar"],
  year: 2017,
  arxiv_id: "1706.03762",
  entry_type: "article",
};
const deepLearning: CitablePaper = {
  ...blank,
  title: "Deep learning",
  authors: ["Yann LeCun", "Yoshua Bengio", "Geoffrey Hinton"],
  year: 2015,
  venue: "Nature",
  volume: "521",
  issue: "7553",
  page_range: "436-444",
  doi: "10.1038/nature14539",
  entry_type: "article-journal",
};
const resnet: CitablePaper = {
  ...blank,
  title: "Deep Residual Learning for Image Recognition",
  authors: ["Kaiming He", "Xiangyu Zhang", "Shaoqing Ren", "Jian Sun"],
  year: 2016,
  venue: "2016 IEEE Conference on Computer Vision and Pattern Recognition (CVPR)",
  page_range: "770-778",
  publisher: "IEEE",
  doi: "10.1109/cvpr.2016.90",
  entry_type: "paper-conference",
};

describe("parseName", () => {
  it("splits given and family names", () => {
    expect(parseName("Ashish Vaswani")).toEqual({ given: "Ashish", family: "Vaswani" });
    expect(parseName("Diederik P. Kingma")).toEqual({ given: "Diederik P.", family: "Kingma" });
    expect(parseName("Le Cun, Yann")).toEqual({ given: "Yann", family: "Le Cun" });
    expect(parseName("Laurens van der Maaten")).toEqual({ given: "Laurens", family: "van der Maaten" });
    expect(parseName("Martin Luther King Jr.")).toEqual({ given: "Martin Luther", family: "King", suffix: "Jr." });
    expect(parseName("Madonna")).toEqual({ family: "Madonna" });
  });

  it("keeps a group as one name", () => {
    expect(parseName("{LIGO Scientific Collaboration}")).toEqual({ literal: "LIGO Scientific Collaboration" });
  });
});

describe("citeKey", () => {
  it("joins surname, year and the first real title word", () => {
    expect(citeKey(attention)).toBe("vaswani2017attention");
    expect(defaultCiteKey({ ...attention, title: "The Ölberg Effect", authors: ["José Núñez"] })).toBe("nunez2017olberg");
    expect(defaultCiteKey({ ...attention, title: "BERT: Pre-training", authors: ["Laurens van der Maaten"] })).toBe("maaten2017bert");
    expect(defaultCiteKey({ ...attention, authors: ["{LIGO Scientific Collaboration}"] })).toBe("ligo2017attention");
    expect(defaultCiteKey({ ...attention, authors: [], year: null })).toBe("unknownattention");
  });

  it("prefers the reader's own key", () => {
    expect(citeKey({ ...attention, cite_key: " Vaswani:2017 " })).toBe("Vaswani:2017");
    expect(toCsl({ ...attention, cite_key: "transformer" }).id).toBe("transformer");
  });
});

describe("a team's reference list", () => {
  const paper = (title: string, authors: string[], day: number, cite_key: string | null = null) => ({
    title, authors, year: 2019, venue: null, doi: null, arxiv_id: null, source_url: null, cite_key, id: title, created_at: `2026-12-0${day}T00:00:00Z`,
  });

  it("gives every paper a key of its own, and earlier papers keep theirs", () => {
    const first = paper("Generating Sequences", ["Rewon Child"], 1);
    const later = paper("Generating Pictures", ["Ann Child"], 2);
    const chosen = paper("Another", ["Bo Lee"], 3, "Child2019generating");
    expect(withUniqueKeys([later, first]).map((p) => p.cite_key)).toEqual(["child2019generatingb", "child2019generating"]);
    // A key someone chose is not changed.
    expect(withUniqueKeys([first, later, chosen]).map((p) => p.cite_key)).toEqual([
      "child2019generatingb",
      "child2019generatingc",
      "Child2019generating",
    ]);
  });

  it("is sorted by the first author", () => {
    const papers = [paper("B", ["Ashish Vaswani"], 1), paper("A", ["Zoe Adams"], 2), paper("Lone title", [], 3), paper("C", ["Bo Adams"], 4)];
    expect(inListOrder(papers).map((p) => p.title)).toEqual(["C", "A", "Lone title", "B"]);
  });
});

describe("entry type", () => {
  it("tells conferences from journals when none was saved", () => {
    for (const venue of ["NeurIPS", "Proceedings of the 34th ICML", "International Conference on Learning Representations"])
      expect(isConference(venue)).toBe(true);
    for (const venue of ["Nature", "Quantum 2, 79 (2018)", "IEEE Transactions on Robotics", "Proceedings of the National Academy of Sciences"])
      expect(isConference(venue)).toBe(false);
    expect(entryType({ ...attention, entry_type: null })).toBe("article");
    expect(entryType({ ...attention, entry_type: null, venue: "NeurIPS" })).toBe("paper-conference");
    expect(entryType({ ...attention, entry_type: "article-journal", venue: "NeurIPS" })).toBe("article-journal");
  });

  it("says what a reference still lacks", () => {
    expect(missingDetails(deepLearning)).toEqual([]);
    expect(missingDetails(attention)).toEqual([]);
    expect(missingDetails({ ...blank, title: "Untitled", authors: [] })).toEqual(["authors", "year", "a DOI, arXiv ID or link"]);
    expect(missingDetails({ ...deepLearning, venue: null })).toEqual(["journal"]);
  });
});

describe("page numbers", () => {
  it("uses the numbers printed on the pages", () => {
    // The CVPR paper is 9 pages, 770 to 778: page 3 of the file is page 772.
    expect(printedPage(3, { pageRange: "770-778", pageCount: 9 })).toEqual({ label: "772", printed: true });
    // An arXiv copy of the same paper has 12 pages, so its own numbers are the honest ones.
    expect(printedPage(3, { pageRange: "770-778", pageCount: 12 })).toEqual({ label: "3", printed: false });
    expect(printedPage(3, { pageRange: "061102", pageCount: 16 })).toEqual({ label: "3", printed: false });
    expect(printedPage(2, { labels: ["i", "ii", "1"], pageCount: 3 })).toEqual({ label: "ii", printed: true });
    expect(printedPage(2, { labels: ["1", "2", "3"], pageRange: "770-772", pageCount: 3 })).toEqual({ label: "771", printed: true });
    expect(printedPage(2, { labels: ["Cover", "A-1"], pageCount: 2 })).toEqual({ label: "2", printed: false });
  });

  it("turns a selection's pages into a locator", () => {
    const numbering = { pageRange: "770-778", pageCount: 9 };
    expect(pageLocator([3], numbering)).toEqual({ value: "772", plural: false, printed: true });
    expect(pageLocator([4, 3, 4], numbering)).toEqual({ value: "772-773", plural: true, printed: true });
    expect(pageLocator([5], { pageCount: 15 })).toEqual({ value: "5", plural: false, printed: false });
  });
});

describe("latexCite", () => {
  it("writes the command for natbib, biblatex and plain BibTeX", () => {
    expect(latexCite("cite", "vaswani2017attention")).toBe("\\cite{vaswani2017attention}");
    expect(latexCite("citet", "k")).toBe("\\citet{k}");
    expect(latexCite("citep", "k", { value: "3", plural: false })).toBe("\\citep[p.~3]{k}");
    expect(latexCite("cite", "k", { value: "3-4", plural: true })).toBe("\\cite[pp.~3--4]{k}");
    expect(latexCite("parencite", "k", { value: "3-4", plural: true })).toBe("\\parencite[3--4]{k}");
    expect(latexCite("nonsense", "k")).toBe("\\cite{k}");
  });
});

describe("quoteWithCitation", () => {
  it("wraps the quote once and tidies its spacing", () => {
    expect(quoteWithCitation(" attention  is\nall “you” need ", "(Vaswani et al., 2017, p. 3)")).toBe(
      "“attention is all “you” need” (Vaswani et al., 2017, p. 3)",
    );
    expect(quoteWithCitation("“already quoted”", "[1, p. 3]")).toBe("“already quoted” [1, p. 3]");
  });
});

describe("sentenceCase", () => {
  it.each([
    ["Attention Is All You Need", "Attention is all you need"],
    ["BERT: Pre-training of Deep Bidirectional Transformers", "BERT: Pre-training of deep bidirectional transformers"],
    ["Why Most Published Research Findings Are False", "Why most published research findings are false"],
    ["Estimating the reproducibility of psychological science", "Estimating the reproducibility of psychological science"],
    ["Little Red Dots at $z \\gtrsim 4$", "Little red dots at $z \\gtrsim 4$"],
  ])("%s", (title, expected) => {
    expect(sentenceCase(title)).toBe(expected);
  });

  it("keeps the capital of a name that the abstract also capitalizes", () => {
    const abstract = "We follow voters in Oregon, and moss growth, over ten years.";
    expect(sentenceCase("A Field Guide to the Mosses of Oregon", abstract)).toBe("A field guide to the mosses of Oregon");
  });
});

describe("formatting with Citation.js", () => {
  let format: Formatter;
  beforeAll(async () => {
    for (const style of STYLES) {
      if (["apa", "harvard1", "vancouver"].includes(style.id)) continue;
      const file = fileURLToPath(new URL(`../../public/csl/${style.id}.csl`, import.meta.url));
      await registerStyle(style.id, readFileSync(file, "utf8"));
    }
    format = await loadFormatter();
  });

  it("writes in-text citations, with and without a page", () => {
    expect(format.inText(attention, "apa")).toBe("(Vaswani et al., 2017)");
    expect(format.inText(attention, "apa", { value: "3", plural: false })).toBe("(Vaswani et al., 2017, p. 3)");
    expect(format.inText(attention, "apa", { value: "3-4", plural: true })).toBe("(Vaswani et al., 2017, pp. 3–4)");
    expect(format.inText(attention, "chicago-author-date", { value: "3", plural: false })).toBe("(Vaswani et al. 2017, 3)");
    expect(format.inText(attention, "modern-language-association", { value: "3", plural: false })).toBe("(Vaswani et al. 3)");
    expect(format.inText(attention, "ieee", { value: "3", plural: false })).toBe("[1, p. 3]");
    expect(format.inText({ ...attention, authors: ["Kaiming He", "Jian Sun"] }, "apa")).toBe("(He & Sun, 2017)");
    expect(format.inText({ ...attention, authors: ["{OpenAI}"] }, "apa")).toBe("(OpenAI, 2017)");
  });

  it("writes a journal article in every style", () => {
    expect(format.reference(deepLearning, "apa").text).toBe(
      "LeCun, Y., Bengio, Y., & Hinton, G. (2015). Deep learning. Nature, 521(7553), 436–444. https://doi.org/10.1038/nature14539",
    );
    expect(format.reference(deepLearning, "apa").html).toContain("<i>Nature</i>");
    expect(format.reference(deepLearning, "ieee").text).toBe(
      "Y. LeCun, Y. Bengio, and G. Hinton, “Deep learning,” Nature, vol. 521, no. 7553, pp. 436–444, 2015, doi: 10.1038/nature14539.",
    );
    expect(format.reference(deepLearning, "nature").text).toBe("LeCun, Y., Bengio, Y. & Hinton, G. Deep learning. Nature 521, 436–444 (2015).");
    expect(format.reference(deepLearning, "vancouver").text).toBe(
      "LeCun Y, Bengio Y, Hinton G. Deep learning. Nature. 2015;521(7553):436–44. doi:10.1038/nature14539",
    );
    for (const style of STYLES) {
      const { text } = format.reference(deepLearning, style.id);
      expect(text, style.id).toContain("LeCun");
      expect(text, style.id).toContain("Nature");
      expect(text, style.id).not.toMatch(/^(\[1\]|1\.)/);
    }
  });

  it("writes a conference paper and an arXiv preprint", () => {
    expect(format.reference(resnet, "ieee").text).toBe(
      "K. He, X. Zhang, S. Ren, and J. Sun, “Deep residual learning for image recognition,” in 2016 IEEE Conference on Computer Vision and Pattern Recognition (CVPR), IEEE, 2016, pp. 770–778. doi: 10.1109/cvpr.2016.90.",
    );
    expect(format.reference(attention, "apa").text).toBe(
      "Vaswani, A., Shazeer, N., & Parmar, N. (2017). Attention is all you need (arXiv:1706.03762). arXiv. https://arxiv.org/abs/1706.03762",
    );
  });

  it("writes a whole list: in the style's order, numbered as it numbers, with two works of a year told apart", () => {
    const smith = (title: string): CitablePaper => ({ ...deepLearning, title, authors: ["Ann Smith"], cite_key: title.toLowerCase() });
    const papers = [smith("Zebras"), smith("Apples"), { ...deepLearning, authors: ["Bo Adams"], cite_key: "adams" }];
    const apa = format.list(papers, "apa");
    expect(apa.map(({ paper }) => paper.cite_key)).toEqual(["adams", "apples", "zebras"]);
    expect(apa.map(({ text }) => /\((\d+\w?)\)/.exec(text)?.[1])).toEqual(["2015", "2015a", "2015b"]);
    expect(apa.every(({ label }) => label === "")).toBe(true);
    const ieee = format.list(papers, "ieee");
    expect(ieee.map(({ paper, label }) => [paper.cite_key, label])).toEqual([["zebras", "[1]"], ["apples", "[2]"], ["adams", "[3]"]]);
    expect(ieee[0].text).toMatch(/^A\. Smith/);
    expect(ieee[0].html).toMatch(/^A\. Smith/);
    for (const { id, numeric } of STYLES) {
      expect(format.list(papers, id).map(({ label }) => label.replace(/\D/g, "")), id).toEqual(numeric ? ["1", "2", "3"] : ["", "", ""]);
    }
  });

  it("cites a conference paper without a DOI from its proceedings", () => {
    const page = "https://proceedings.neurips.cc/paper_files/paper/2017/hash/3f5ee-Abstract.html";
    const published: CitablePaper = {
      ...attention,
      authors: ["Ashish Vaswani", "Łukasz Kaiser"],
      venue: "Advances in Neural Information Processing Systems",
      volume: "30",
      page_range: "5998-6008",
      published_url: page,
      entry_type: "paper-conference",
    };
    expect(format.reference(published, "apa").text).toBe(
      `Vaswani, A., & Kaiser, Ł. (2017). Attention is all you need. Advances in Neural Information Processing Systems, 30, 5998–6008. ${page}`,
    );
    const entry = format.bibtex(published, "bibtex");
    expect(entry).toContain("Kaiser, \\L{}ukasz");
    expect(entry).toContain("volume = {30}");
    expect(entry.split(page)).toHaveLength(2); // the address once, not again in "howpublished"
    expect(entry).not.toContain("howpublished");
    expect(defaultCiteKey({ ...published, authors: ["Łukasz Łoś"] })).toBe("los2017attention");
  });

  it("copes with a paper that has no details yet", () => {
    const bare = { ...blank, title: "Scanned notes", authors: [] };
    expect(format.inText(bare, "apa")).toBe("(Scanned Notes, n.d.)");
    expect(format.reference(bare, "apa").text).toBe("Scanned notes. (n.d.).");
    expect(format.bibtex(bare, "bibtex")).toContain("@article{unknownscanned,");
  });

  it("writes BibTeX with the paper's key", () => {
    const entry = format.bibtex(deepLearning, "bibtex");
    expect(entry.startsWith("@article{lecun2015deep,")).toBe(true);
    expect(entry).toContain("author = {LeCun, Yann and Bengio, Yoshua and Hinton, Geoffrey}");
    expect(entry).toContain("journal = {Nature}");
    expect(entry).toContain("pages = {436--444}");
    expect(entry).toContain("year = {2015}");
    const conference = format.bibtex({ ...resnet, cite_key: "He2016" }, "bibtex");
    expect(conference.startsWith("@inproceedings{He2016,")).toBe(true);
    expect(conference).toContain("booktitle = {2016 {IEEE} {Conference}");
  });

  it("writes an arXiv preprint the way arXiv does", () => {
    const entry = format.bibtex(attention, "bibtex");
    expect(entry.startsWith("@misc{vaswani2017attention,")).toBe(true);
    expect(entry).toContain("eprint = {1706.03762}");
    expect(entry).toContain("archivePrefix = {arXiv}");
    expect(entry).not.toContain("publisher");
    expect(entry.trimEnd().endsWith("}")).toBe(true);
    expect(format.bibtex(attention, "biblatex")).toContain("eprinttype = {arXiv}");
    // Published in a journal, it is an article again, with the DOI.
    expect(format.bibtex({ ...deepLearning, arxiv_id: "1234.5678" }, "bibtex").startsWith("@article{")).toBe(true);
  });

  it("escapes LaTeX characters and accents, and keeps groups whole", () => {
    const entry = format.bibtex(
      { ...deepLearning, title: "Q&A at 100% scale", authors: ["José Núñez", "{The LIGO & Virgo Collaborations}"] },
      "bibtex",
    );
    expect(entry).toContain("Q\\&{A} at 100\\% scale");
    expect(entry).toContain("{The LIGO \\& Virgo Collaborations}");
    expect(entry).not.toContain("é");
  });

  it("writes RIS for reference managers", () => {
    const ris = format.ris(deepLearning);
    expect(ris).toContain("TY  - JOUR");
    expect(ris).toContain("AU  - LeCun, Yann");
    expect(ris).toContain("DO  - 10.1038/nature14539");
  });
});

describe("safeReferenceHtml", () => {
  it("keeps italics and drops everything else", () => {
    expect(safeReferenceHtml('<div class="csl-entry">A. <i>Nature</i> <script>x</script><img src=x onerror=y></div>')).toBe(
      "A. <i>Nature</i> x",
    );
  });

  it("lets no tag through that is not closed, or that markers of our own would make", () => {
    const tag = /<(?!\/?(?:i|b|em|strong|sup|sub)>)/;
    expect(safeReferenceHtml("<img src=x onerror=y <i>x</i>")).not.toMatch(tag);
    expect(safeReferenceHtml("\u0001img src=x onerror=y\u0002")).not.toMatch(tag);
  });

  it("keeps a title's characters from becoming markup", async () => {
    const paper = { ...deepLearning, title: "\u0001img src=x onerror=y\u0002 <img src=x onerror=y <i>x</i>" };
    const { html } = await (await loadFormatter()).reference(paper, "apa");
    expect(html).not.toMatch(/<(?!\/?(?:i|b|em|strong|sup|sub)>)/);
  });
});
