/** What helps to write a paper: its usual headings, signs that no keyboard has, and word counts. */
import type { JSONContent } from "@tiptap/core";

import { limitOf } from "./notebook-format";
import { countWords, eachNode, wordsInLine } from "./notebook-schema";
import { isDeleted } from "./notebook-suggest";

type Outline = { name: string; headings: Array<[level: 1 | 2, text: string]> };
export const PAPER_OUTLINES: Outline[] = [
  {
    name: "Research article",
    headings: [
      [1, "Abstract"],
      [1, "Introduction"],
      [1, "Methods"],
      [2, "Data"],
      [2, "Procedure"],
      [2, "Analysis"],
      [1, "Results"],
      [1, "Discussion"],
      [2, "Limitations"],
      [1, "Conclusion"],
      [1, "Acknowledgments"],
    ],
  },
  {
    name: "Conference paper",
    headings: [
      [1, "Abstract"],
      [1, "Introduction"],
      [1, "Related work"],
      [1, "Method"],
      [1, "Experiments"],
      [2, "Setup"],
      [2, "Results"],
      [2, "Ablations"],
      [1, "Limitations"],
      [1, "Conclusion"],
    ],
  },
  {
    name: "Literature review",
    headings: [
      [1, "Abstract"],
      [1, "Introduction"],
      [1, "Search and selection"],
      [2, "Sources searched"],
      [2, "Criteria"],
      [1, "Findings by theme"],
      [1, "Where the studies disagree"],
      [1, "Gaps"],
      [1, "Conclusion"],
    ],
  },
  {
    name: "Thesis chapter",
    headings: [
      [1, "Introduction"],
      [2, "Question of this chapter"],
      [1, "Background"],
      [1, "Approach"],
      [1, "Findings"],
      [1, "Discussion"],
      [1, "Summary and link to the next chapter"],
    ],
  },
  {
    name: "Research proposal",
    headings: [
      [1, "Summary"],
      [1, "Background and significance"],
      [1, "Aims"],
      [1, "Preliminary work"],
      [1, "Research plan"],
      [2, "Design"],
      [2, "Analysis"],
      [2, "Risks and alternatives"],
      [1, "Timeline"],
      [1, "Budget"],
    ],
  },
];

const signs = (text: string): Array<[string, string]> => text.split(", ").map((each) => [each.slice(0, each.indexOf(" ")), each.slice(each.indexOf(" ") + 1)]);
export const SYMBOLS = [
  { name: "Math", signs: signs("± plus or minus, × times, ÷ divided by, − minus, · dot, ≈ approximately, ≠ not equal, ≤ at most, ≥ at least, ≪ much less, ≫ much greater, ∝ proportional to, ∞ infinity, √ root, ∑ sum, ∏ product, ∫ integral, ∂ partial, ∇ nabla gradient, ∆ change delta, ° degree, ′ prime, ″ double prime, ‰ per mille, ½ half, ¼ quarter, ¾ three quarters") },
  { name: "Greek", signs: signs("α alpha, β beta, γ gamma, δ delta, ε epsilon, ζ zeta, η eta, θ theta, κ kappa, λ lambda, μ mu, ν nu, ξ xi, π pi, ρ rho, σ sigma, τ tau, φ phi, χ chi, ψ psi, ω omega, Γ capital gamma, Δ capital delta, Θ capital theta, Λ capital lambda, Π capital pi, Σ capital sigma, Φ capital phi, Ψ capital psi, Ω capital omega") },
  { name: "Sets and logic", signs: signs("∈ element of, ∉ not an element of, ⊂ subset, ⊆ subset or equal, ∪ union, ∩ intersection, ∅ empty set, ∀ for all, ∃ there exists, ¬ not, ∧ and, ∨ or, ⇒ implies, ⇔ if and only if, ℝ real numbers, ℕ natural numbers, ℤ integers") },
  { name: "Arrows", signs: signs("→ right arrow, ← left arrow, ↑ up arrow, ↓ down arrow, ↔ left right arrow, ↦ maps to") },
  { name: "Raised and lowered", signs: signs("¹ superscript one, ² superscript two squared, ³ superscript three cubed, ⁻ superscript minus, ₀ subscript zero, ₁ subscript one, ₂ subscript two, ₃ subscript three") },
  { name: "Text", signs: signs("– en dash range, — em dash, … ellipsis, • bullet, § section, ¶ paragraph, † dagger, ‡ double dagger, © copyright, ® registered, ™ trademark, € euro, £ pound, ¥ yen, « left guillemet, » right guillemet, Å angstrom, ✓ check mark") },
];

const wordsOf = (node: JSONContent): string => isDeleted(node) ? "" : (node.type === "text" ? (node.text ?? "") : (wordsInLine(node) ?? (node.content ?? []).map(wordsOf).join("")));

/** The characters of the same words that are counted. */
function charactersIn(doc: JSONContent): { characters: number; letters: number } {
  let text = "";
  for (const node of eachNode(doc)) {
    if (node.type === "text") text += node.text ?? "";
    else if (node.type === "passage") text += String(node.attrs?.quote ?? "");
    else text += wordsInLine(node) ?? "";
  }
  return { characters: [...text].length, letters: [...text.replace(/\s/g, "")].length };
}

export interface SectionCount {
  /** Null for what stands before the first heading. */
  title: string | null;
  depth: number;
  /** With the sections inside it. */
  words: number;
  /** How many it may have, 0 for no limit. */
  limit: number;
  /** Which of the blocks of the notebook its heading is; -1 for none. */
  block: number;
}

export function wordsBySection(doc: JSONContent): { words: number; characters: number; letters: number; sections: SectionCount[] } {
  const sections: Array<SectionCount & { level: number }> = [];
  let open: typeof sections = [];
  for (const [block, node] of (doc.content ?? []).entries()) {
    if (node.type === "heading") {
      const level = Number(node.attrs?.level ?? 1);
      open = open.filter((each) => each.level < level && each.title !== null);
      const section = { title: wordsOf(node).trim() || "Untitled", depth: open.length, words: 0, level, limit: limitOf(node.attrs?.limit), block };
      sections.push(section);
      open.push(section);
      continue;
    }
    const words = countWords({ type: "doc", content: [node] });
    if (!open.length && words) {
      const before = { title: null, depth: 0, words: 0, level: 0, limit: 0, block: -1 };
      sections.push(before);
      open = [before];
    }
    for (const each of open) each.words += words;
  }
  return { words: countWords(doc), ...charactersIn(doc), sections: sections.map(({ title, depth, words, limit, block }) => ({ title, depth, words, limit, block })) };
}
