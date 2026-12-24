import { expect, test } from "vitest";

import type { LinkedPaper, PaperSummary, WebLink } from "./api";
import { matchesWebLink, ownedPaper, shortAddress, siteName } from "./web-links";

const linked: LinkedPaper = { label: "Attention Is All You Need", link: "https://arxiv.org/abs/1706.03762", arxiv_id: "1706.03762", doi: null };
const link: WebLink = {
  id: "1",
  url: "https://www.example.org/posts/attention/",
  title: "A visual guide",
  site: null,
  description: "",
  note: "Best intro to queries and keys",
  papers: [linked],
  status: "read",
  folder_id: null,
  created_at: "",
};

test("addresses are shown the way people read them", () => {
  expect(shortAddress(link.url)).toBe("example.org/posts/attention");
  expect(shortAddress("https://x.org/%E0%A4%A")).toBe("x.org/%E0%A4%A");
  expect(shortAddress("nonsense")).toBe("nonsense");
  expect(siteName(link)).toBe("example.org");
  expect(siteName({ ...link, site: "Distill" })).toBe("Distill");
});

test("a search looks at the title, note and linked papers", () => {
  expect(matchesWebLink(link, "visual queries")).toBe(true);
  expect(matchesWebLink(link, " all you need ")).toBe(true);
  expect(matchesWebLink(link, "visual cooking")).toBe(false);
});

test("a linked paper is matched to the library's copy", () => {
  const paper = { id: "p", arxiv_id: "1706.03762v5", doi: null, source_url: null } as PaperSummary;
  const other = { id: "q", arxiv_id: null, doi: null, source_url: null } as PaperSummary;
  expect(ownedPaper(linked, [other, paper])?.id).toBe("p");
  expect(ownedPaper({ ...linked, arxiv_id: null }, [other, paper])).toBeUndefined();
  const pdf = { label: "a.pdf", link: "https://x.org/a.pdf", arxiv_id: null, doi: null };
  expect(ownedPaper(pdf, [{ ...other, source_url: pdf.link }])?.id).toBe("q");
});
