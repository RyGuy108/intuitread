/** A notebook as LaTeX: `main.tex`, `references.bib` and its figures, to compile here or in Overleaf. */
import type { JSONContent } from "@tiptap/core";
import katex from "katex";

import { citeKey, latexCite, withUniqueKeys } from "./citation";
import type { Formatter } from "./citation-engine";
import { findStyle } from "./cite-styles";
import { captionOf, quoted } from "./copy";
import { columnWidths, FIGURE_SCALE, figureCite, figureFiles, figureKey, footnoteText, imageKey, listed as listRows, passageCite, refLabel, tableCaption, tableGrid, type NotebookExport } from "./notebook-export";
import { locatorOf, workFor, workKey, type CitedWork } from "./notebook-citations";
import { alignOf, indentOf, INKS, isWrapped, MARGINS, namedAuthors, numbersOfSections, pageOf, standOf, takesNumber, wrappedSize } from "./notebook-format";
import { isStatement, numbersOf, type Kind, type Numbered } from "./notebook-numbers";
import { isCounted, STATEMENT_KINDS, statementOf } from "./notebook-statements";
import type { CitationAttrs, FigureAttrs, ImageAttrs, PassageAttrs } from "./notebook-schema";

/** Signs that pdfLaTeX has no letter for, as commands of its math. */
const SIGNS: Record<string, string> = Object.fromEntries(
  (
    "α alpha β beta γ gamma δ delta ε varepsilon ϵ epsilon ζ zeta η eta θ theta ϑ vartheta ι iota κ kappa λ lambda μ mu µ mu ν nu ξ xi π pi ρ rho σ sigma ς varsigma τ tau " +
    "υ upsilon φ varphi ϕ phi χ chi ψ psi ω omega Γ Gamma Δ Delta ∆ Delta Θ Theta Λ Lambda Ξ Xi Π Pi Σ Sigma Υ Upsilon Φ Phi Ψ Psi Ω Omega Ω Omega " +
    "≤ leq ≥ geq ≠ neq ≈ approx ≡ equiv ∼ sim ≃ simeq ≅ cong ∝ propto ± pm ∓ mp × times ÷ div ⋅ cdot ∙ bullet ∘ circ ∗ ast ∞ infty ∂ partial ∇ nabla ∑ sum ∏ prod ∫ int " +
    "∈ in ∉ notin ∋ ni ⊂ subset ⊆ subseteq ⊃ supset ⊇ supseteq ∪ cup ∩ cap ∅ emptyset ∀ forall ∃ exists ∧ wedge ∨ vee ¬ neg ⊕ oplus ⊗ otimes ⊙ odot ⊥ perp ∥ parallel " +
    "→ rightarrow ← leftarrow ↔ leftrightarrow ⇒ Rightarrow ⇐ Leftarrow ⇔ Leftrightarrow ↦ mapsto ↑ uparrow ↓ downarrow ⟨ langle ⟩ rangle ⌈ lceil ⌉ rceil ⌊ lfloor ⌋ rfloor " +
    "≪ ll ≫ gg ℓ ell ℏ hbar ℜ Re ℑ Im ∠ angle △ triangle ⋆ star ★ bigstar † dagger ‡ ddagger ′ prime ✓ checkmark □ square ■ blacksquare ⊤ top"
  )
    .split(" ")
    .reduce<string[][]>((pairs, word, index, all) => (index % 2 ? pairs : [...pairs, [word, `\\${all[index + 1]}`]]), []),
);
Object.assign(SIGNS, { "−": "-", "√": "\\surd", "″": "''", "ℝ": "\\mathbb{R}", "ℕ": "\\mathbb{N}", "ℤ": "\\mathbb{Z}", "ℚ": "\\mathbb{Q}", "ℂ": "\\mathbb{C}", "𝔼": "\\mathbb{E}" });
const SPECIAL: Record<string, string> = {
  "\\": "\\textbackslash{}", "{": "\\{", "}": "\\}", $: "\\$", "&": "\\&", "#": "\\#", "%": "\\%", _: "\\_", "~": "\\textasciitilde{}", "^": "\\textasciicircum{}",
  "\u00a0": "~", "\u202f": "~", "…": "\\ldots{}",
}; // prettier-ignore
const RAISED = "⁰¹²³⁴⁵⁶⁷⁸⁹";
const LOWERED = "₀₁₂₃₄₅₆₇₈₉";
/** What the usual fonts have: Latin with accents, and the marks of printed text. */
const PRINTABLE = /[\n\t\u0020-\u007e\u00a1-\u00ff\u0100-\u017f\u2002-\u200a\u2010-\u2015\u2018-\u201e\u2022\u2026\u2030\u2039\u203a\u20ac\u2122]/u;

function tidied(text: string): string {
  return text
    .normalize("NFC")
    .replace(/[\ufb00-\ufb06\u{1d400}-\u{1d7ff}]/gu, (char) => char.normalize("NFKC")) // ligatures, and the letters of a PDF's formulas
    .replace(/[\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2064\ufe00-\ufe0f\ufeff]/g, "")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, " ");
}

/** Words as LaTeX prints them, whatever is in them. */
export function escapeTex(text: string): string {
  return tidied(text)
    .replace(/([-<>,`'])(?=\1)/g, "$1\u0000") // or two hyphens would become a dash
    .replace(/[\s\S]/gu, (char) => {
      if (char === "\u0000") return "{}";
      if (SPECIAL[char]) return SPECIAL[char];
      if (SIGNS[char]) return `\\ensuremath{${SIGNS[char]}}`;
      if (RAISED.includes(char)) return `\\textsuperscript{${RAISED.indexOf(char)}}`;
      if (LOWERED.includes(char)) return `\\textsubscript{${LOWERED.indexOf(char)}}`;
      return char;
    });
}

/** Whether pdfLaTeX, which most journals use, has every letter of this. */
const usualLetters = (text: string) => [...tidied(text)].every((char) => PRINTABLE.test(char) || !!SIGNS[char] || RAISED.includes(char) || LOWERED.includes(char));

function mathTex(latex: string): string | null {
  try {
    // What KaTeX can't read would stop LaTeX too, and then there is no document at all.
    katex.renderToString(latex, { throwOnError: true, strict: false, displayMode: true });
  } catch {
    return null;
  }
  return latex
    .trim()
    .replace(/\n\s*\n/g, "\n") // an empty line ends a formula
    .replace(/[^\u0000-\u007f]/gu, (char) => (SIGNS[char] ? `${SIGNS[char]} ` : `\\text{${escapeTex(char)}}`));
}

/** An equation that LaTeX numbers once, however many lines it has. */
function inEquation(math: string, label: string): string {
  const inner = math
    .replace(/^\\begin\{equation\*?\}([\s\S]*)\\end\{equation\*?\}$/, "$1")
    .replace(/\\(begin|end)\{(align|flalign|alignat|gather|multline)\*?\}/g, (_, end: string, name: string) => `\\${end}{${{ alignat: "alignedat", gather: "gathered", multline: "gathered" }[name] ?? "aligned"}}`)
    .trim();
  const lines = /\\\\/.test(inner) && !/\\begin/.test(inner) ? `\\begin{gathered}\n${inner}\n\\end{gathered}` : inner;
  return `\\begin{equation}${label}\n${lines}\n\\end{equation}`;
}

const ENVIRONMENT = /^\\begin\{(?:align|alignat|gather|equation|multline|flalign)\*?\}/;

export interface LatexParts {
  body: string;
  /** The works cited, with the keys used in the text. */
  cited: CitedWork[];
}

/** The writing alone, without a preamble: what is pasted into a document that has one. */
export function latexBody(source: NotebookExport, style: string): LatexParts {
  const numbered = !!findStyle(style).numeric;
  // Keys as the .bib file has them, without what would end a \cite.
  const listed = source.cites.references;
  const keyed = withUniqueKeys(listed.map(({ paper }) => ({ ...paper, cite_key: citeKey(paper).replace(/[^\x21-\x7e]|[{}%#\\,~"'()=$&^]/g, "") || null })));
  const byWork = new Map(listed.map(({ key }, index) => [key, keyed[index]]));
  const images = figureFiles(source, "figures");

  const cite = (cited: Partial<CitationAttrs> & Pick<CitationAttrs, "paperId" | "sourceId" | "work">): string => {
    const work = byWork.get(workKey(cited)) ?? null;
    if (!work) {
      const kept = workFor(cited, source.works);
      return kept ? escapeTex(`(${kept.title})`) : "";
    }
    const command = cited.narrative ? "citet" : numbered ? "cite" : "citep";
    if (cited.object) return `\\${command}[${escapeTex(cited.object)}]{${citeKey(work)}}`;
    return latexCite(command, citeKey(work), locatorOf(cited, work));
  };
  const { items, byAnchor } = numbersOf(source);
  const keyFor = (kind: Kind, anchor: string) => `${isStatement(kind) ? "thm" : { Figure: "fig", Table: "tab", Equation: "eq" }[kind]}:${anchor.replace(/[^A-Za-z0-9]/g, "")}`;
  const labelled = ({ kind, anchor }: Numbered) => (anchor && byAnchor.has(anchor) ? `\\label{${keyFor(kind, anchor)}}` : "");
  const referred = (ref: JSONContent) => {
    const item = byAnchor.get(String(ref.attrs?.to));
    return item?.anchor ? `${item.kind}~\\ref{${keyFor(item.kind, item.anchor)}}` : escapeTex(refLabel(ref));
  };
  const inlineMath = (latex: string) => {
    const math = mathTex(latex);
    return math === null ? `\\texttt{${escapeTex(latex)}}` : `$${math}$`;
  };
  const inline = (node: JSONContent): string => {
    let out = "";
    for (const child of node.content ?? []) {
      if (child.type === "text") out += marked(child);
      else if (child.type === "citation") out += cite(child.attrs as CitationAttrs);
      else if (child.type === "inlineMath") out += inlineMath(String(child.attrs?.latex ?? ""));
      else if (child.type === "ownRef") out += referred(child);
      else if (child.type === "footnote") out += `\\footnote{${escapeTex(footnoteText(child))}}`;
      else if (child.type === "hardBreak") out += `${out.trim() ? "" : "\\leavevmode"}\\newline\n`;
      else out += inline(child);
    }
    return out;
  };

  /** `points` is how large a pixel of the picture is, when it has its own size. */
  const included = (key: string, size: number | null | undefined, points: number, widest: number): string => {
    const picture = source.pictures.get(key);
    const file = images.get(key);
    if (!picture || !file) return "";
    if (size) return `\\includegraphics[width=${(size / 100).toFixed(2)}\\linewidth,height=560bp,keepaspectratio]{${file.path}}`;
    return `\\includegraphics[width=${Math.round(picture.width * Math.min(points, widest / picture.width, 560 / picture.height))}bp]{${file.path}}`;
  };
  /** A picture with its caption, which LaTeX numbers where the notebook does. */
  const captioned = (drawn: string, caption: string, item: Numbered | undefined, floats: boolean): string => {
    const numbered = item && `{${caption}}${labelled(item)}`;
    const kind = item?.kind === "Table" ? "table" : "figure";
    return floats && drawn && (numbered || caption)
      ? `\\begin{${kind}}[!htbp]\n\\centering\n${drawn}\n${numbered ? `\\caption${numbered}` : `\\caption*{${caption}}`}\n\\end{${kind}}`
      : `\\begin{center}\n${[drawn, numbered ? `\\captionof{${kind}}${numbered}` : caption].filter(Boolean).join("\\par\n")}\n\\end{center}`;
  };
  /** One with the writing around it, or at a side. */
  const standing = (node: JSONContent, drawn: string, caption: string, floats: boolean): string => {
    const stand = standOf(node.attrs?.stand);
    const item = items.get(node);
    if (!stand || !drawn || !floats) return captioned(drawn, caption, item, floats);
    if (!isWrapped(stand)) return captioned(drawn, caption, item, false).replace(/^\\begin\{center\}/, `\\begin{flush${stand}}`).replace(/\\end\{center\}$/, `\\end{flush${stand}}`);
    const width = (wrappedSize(node.attrs?.size as number | null) / 100).toFixed(2);
    const kind = item?.kind === "Table" ? "wraptable" : "wrapfigure";
    const words = item ? `\\caption{${caption}}${labelled(item)}` : caption && `\\caption*{${caption}}`;
    return `\\begin{${kind}}{${stand === "wrapLeft" ? "l" : "r"}}{${width}\\linewidth}\n\\centering\n${drawn.replace(/\[[^\]]*\]/, "[width=\\linewidth,height=560bp,keepaspectratio]")}\n${words}\n\\end{${kind}}`;
  };
  const image = (node: JSONContent, floats: boolean): string => {
    const attrs = node.attrs as ImageAttrs;
    const drawn = included(imageKey(attrs), attrs.size, 0.75, floats ? 460 : 380);
    const caption = attrs.caption.trim() && `\\textit{${escapeTex(attrs.caption.trim())}}`;
    return drawn || caption || items.has(node) ? standing(node, drawn, caption, floats) : "";
  };
  const figure = (node: JSONContent, floats: boolean): string => {
    const attrs = node.attrs as FigureAttrs;
    const image = included(figureKey(attrs), attrs.size, FIGURE_SCALE, floats ? 460 : 380);
    // The paper's own number stays in the caption.
    const caption = [captionOf(attrs) && `\\textit{${escapeTex(captionOf(attrs))}}`, cite(figureCite(attrs))].filter(Boolean).join(" ");
    return standing(node, image, caption, floats);
  };

  const table = (node: JSONContent): string => {
    const grid = tableGrid(node);
    const written = (cell: JSONContent) => {
      const words = (cell.content ?? []).map((child) => (child.type === "blockMath" ? inlineMath(String(child.attrs?.latex ?? "")) : inCell(child))).filter(Boolean).join("\\newline ");
      return cell.type === "tableHeader" && words ? `\\textbf{${words}}` : words;
    };
    const columns = Math.max(1, ...grid.map((row) => row.length));
    const shares = columnWidths(node) ?? Array.from({ length: columns }, () => 1 / columns);
    const width = (from: number, count: number) => `p{\\dimexpr ${shares.slice(from, from + count).reduce((sum, share) => sum + share, 0).toFixed(4)}\\linewidth-2\\tabcolsep\\relax}`;
    const rows = grid.map((row) => {
      const cells = Array.from({ length: columns }, (_, index) => ({ index, place: row[index] })).filter(({ place }) => !place?.across);
      const texts = cells.map(({ index, place }) => {
        const text = place && !place.down ? written(place.cell) : "";
        const span = Number(place?.cell.attrs?.colspan ?? 1);
        return span > 1 ? `\\multicolumn{${span}}{|${width(index, span)}|}{${text}}` : text || "{}";
      });
      return `${texts.join(" & ")} \\\\ \\hline`;
    });
    const words = tableCaption(node) && `\\textit{${escapeTex(tableCaption(node))}}`;
    const item = items.get(node);
    const caption = item ? `\\caption{${words}}${labelled(item)}\\\\\n` : words && `\\caption*{${words}}\\\\\n`;
    const columnsOf = `{|${shares.map((_, index) => `${width(index, 1)}|`).join("")}}`;
    // A longtable can't stand in two columns.
    if (pageOf(source.doc.attrs?.page).columns === 2)
      return `\\begin{table*}[!htbp]\n\\centering\n${caption.replace(/\\\\\n$/, "\n")}\\begin{tabular}${columnsOf}\n\\hline\n${rows.join("\n")}\n\\end{tabular}\n\\end{table*}`;
    return `\\begin{longtable}${columnsOf}\n${caption}\\hline\n${rows.join("\n")}\n\\end{longtable}`;
  };
  /** Lists and quotes in a cell as lines: their environments don't fit in every column. */
  const inCell = (node: JSONContent): string => {
    if (node.type === "passage" || node.type === "figure") return node.type === "passage" ? passage(node.attrs as PassageAttrs) : cite(figureCite(node.attrs as FigureAttrs));
    if (node.type === "image") {
      const attrs = node.attrs as ImageAttrs;
      const drawn = images.has(imageKey(attrs)) ? `\\includegraphics[width=\\linewidth,height=300bp,keepaspectratio]{${images.get(imageKey(attrs))!.path}}` : "";
      return [drawn, escapeTex(attrs.caption.trim())].filter(Boolean).join("\\newline ");
    }
    if (/List$|^listItem$|^taskItem$|^blockquote$/.test(node.type ?? "")) return (node.content ?? []).map((child) => (child.type === "taskItem" ? `${box(child)} ${inCell(child)}` : child.type === "listItem" ? `\\textbullet{} ${inCell(child)}` : inCell(child))).join("\\newline ");
    if (node.type === "table") return (node.content ?? []).map((row) => (row.content ?? []).map(inCell).join(" ")).join("\\newline ");
    return node.type === "codeBlock" ? `\\texttt{${inline(node)}}` : inline(node);
  };
  const box = (item: JSONContent) => (item.attrs?.checked ? "$\\boxtimes$" : "$\\square$");
  const passage = (attrs: PassageAttrs) => `${escapeTex(quoted(attrs.quote))} ${cite(passageCite(attrs))}`.trim();

  const sections = pageOf(source.doc.attrs?.page).sections ? numbersOfSections(source.doc) : null;
  /** A paragraph that doesn't stand at the left. */
  const stood = (words: string, { attrs }: JSONContent): string => {
    const align = alignOf(attrs?.align);
    const indent = indentOf(attrs?.indent);
    if (!words.trim()) return words;
    const placed = align === "center" ? `\\begin{center}\n${words}\n\\end{center}` : align === "right" ? `\\begin{flushright}\n${words}\n\\end{flushright}` : words;
    return indent ? `{\\leftskip=${indent * 2}em\\relax\n${placed}\\par}` : placed;
  };
  const block = (node: JSONContent, top: boolean): string => {
    switch (node.type) {
      case "heading": {
        const words = inline(node);
        // A footnote can't go along into the headers and bookmarks.
        const bare = words.includes("\\footnote{") ? `[${inline({ ...node, content: (node.content ?? []).filter(({ type }) => type !== "footnote") })}]` : "";
        return words.trim() && `\\${["section", "subsection", "subsubsection"][Number(node.attrs?.level ?? 1) - 1] ?? "subsubsection"}${sections && !sections.has(node) && !takesNumber(words) ? "*" : ""}${bare}{${words}}`;
      }
      case "blockquote":
        return `\\begin{quote}\n${blocks(node.content ?? [], false)}\n\\end{quote}`;
      case "passage":
        return `\\begin{quote}\n${passage(node.attrs as PassageAttrs)}\n\\end{quote}`;
      case "figure":
        return figure(node, top);
      case "image":
        return image(node, top);
      case "bulletList":
      case "orderedList": {
        const name = node.type === "bulletList" ? "itemize" : "enumerate";
        const start = Number(node.attrs?.start ?? 1);
        const items = (node.content ?? []).map((item) => {
          const text = blocks(item.content ?? [], false);
          return `\\item ${/^\s*\[/.test(text) ? "{}" : ""}${text}`; // or "[" would be its label
        });
        return items.length ? `\\begin{${name}}${name === "enumerate" && start !== 1 ? `[start=${start}]` : ""}\n${items.join("\n")}\n\\end{${name}}` : "";
      }
      case "taskList": {
        const items = (node.content ?? []).map((item) => `\\item[${box(item)}] ${blocks(item.content ?? [], false)}`);
        return items.length ? `\\begin{itemize}\n${items.join("\n")}\n\\end{itemize}` : "";
      }
      case "pageBreak":
        return "\\clearpage";
      case "contents":
        {
          const { title, of, rows } = listRows(source, node, { items });
          if (of === "headings") return "\\tableofcontents";
          if (!rows.length) return "";
          // LaTeX lists what it numbers itself.
          if (of !== "abbreviations" && source.numbered) return of === "figures" ? "\\listoffigures" : "\\listoftables";
          return `\\paragraph*{${title}}\\mbox{}\n\\begin{description}\n${rows.map(({ label, text }) => `\\item[${label ? `{${escapeTex(label)}}` : "\\textbullet"}] ${escapeTex(text)}`).join("\n")}\n\\end{description}`;
        }
      case "statement": {
        const kind = statementOf(node.attrs?.kind);
        const name = escapeTex(String(node.attrs?.title ?? "").trim());
        const item = items.get(node);
        const words = blocks(node.content ?? [], false);
        const environment = kind.toLowerCase();
        const called = kind === "Proof" && name ? `Proof (${name})` : name;
        return `\\begin{${environment}}${called ? `[{${called}}]` : ""}${item ? labelled(item) : ""}\n${words || "\\leavevmode"}\n\\end{${environment}}`;
      }
      case "codeBlock": {
        const lines = (node.content ?? []).map((child) => child.text ?? "").join("").split("\n");
        return `\\begin{quote}\\ttfamily\n\\mbox{}${lines.map((line) => escapeTex(line.replace(/\t/g, "    ")).replace(/^ +| {2,}/g, (gap) => "~".repeat(gap.length)) || "~").join("\\\\\n\\mbox{}")}\n\\end{quote}`; // the box keeps the spaces that a line starts with
      }
      case "blockMath": {
        const latex = String(node.attrs?.latex ?? "");
        const math = mathTex(latex);
        const item = items.get(node);
        if (item) return inEquation(math ?? `\\text{\\texttt{${escapeTex(latex)}}}`, labelled(item));
        if (math === null) return `\\begin{center}\n\\texttt{${escapeTex(latex)}}\n\\end{center}`;
        if (!math) return "";
        if (ENVIRONMENT.test(math)) return math;
        return `\\[\n${/\\\\/.test(math) && !/\\begin/.test(math) ? `\\begin{gathered}\n${math}\n\\end{gathered}` : math}\n\\]`;
      }
      case "horizontalRule":
        return "\\par\\noindent\\hrulefill\\par";
      case "table":
        return table(node);
      default:
        return stood(inline(node), node);
    }
  };
  const blocks = (nodes: JSONContent[], top: boolean) => nodes.map((node) => block(node, top)).filter((text) => text.trim()).join("\n\n");
  return { body: blocks(source.doc.content ?? [], true), cited: keyed };
}

function marked({ text = "", marks = [] }: JSONContent): string {
  const names = new Set(marks.map((mark) => mark.type));
  let out = escapeTex(text);
  if (names.has("code")) out = `\\texttt{${out}}`;
  if (names.has("bold")) out = `\\textbf{${out}}`;
  if (names.has("italic")) out = `\\textit{${out}}`;
  if (names.has("underline")) out = `\\uline{${out}}`;
  if (names.has("strike")) out = `\\sout{${out}}`;
  if (names.has("superscript")) out = `\\textsuperscript{${out}}`;
  if (names.has("subscript")) out = `\\textsubscript{${out}}`;
  const ink = marks.find((mark) => mark.type === "ink")?.attrs?.name as string;
  if (Object.hasOwn(INKS, ink ?? "")) out = `\\textcolor[HTML]{${INKS[ink].paper}}{${out}}`;
  const href = marks.find((mark) => mark.type === "link")?.attrs?.href as string | undefined;
  return href ? `\\href{${href.replace(/[\\{}\s]/g, encodeURIComponent).replace(/([%#&_~^$])/g, "\\$1").replace(/\\([_~^$&])/g, "$1")}}{${out}}` : out;
}

export interface LatexProject {
  /** The files of the .zip, by path. */
  files: Record<string, string>;
  /** Its pictures, as data: addresses. */
  images: Array<{ path: string; src: string }>;
  /** It has letters that only XeLaTeX prints, which is chosen in Overleaf's menu. */
  needsXeLatex: boolean;
}

export function toLatex(source: NotebookExport, format: Formatter, style: string): LatexProject {
  const { body, cited } = latexBody(source, style);
  const bib = cited.length ? `${cited.map((work) => format.bibtex(work, "bibtex")).join("\n\n")}\n` : "";
  const title = escapeTex(source.title);
  const words = [source.title, body, bib].join("\n");
  const needsXeLatex = !usualLetters(words);
  const numbered = !!findStyle(style).numeric;
  const chinese = /\p{Script=Han}/u.test(words);
  const page = pageOf(source.doc.attrs?.page);
  const authors = namedAuthors(page).split("\n").map((line) => escapeTex(line.trim())).filter(Boolean);
  const used = STATEMENT_KINDS.filter((kind) => kind !== "Proof" && body.includes(`\\begin{${kind.toLowerCase()}}`));
  const statements = used.length || body.includes("\\begin{proof}") ? ["\\usepackage{amsthm}", ...used.map((kind) => `${kind === "Definition" || kind === "Example" ? "\\theoremstyle{definition}" : isCounted(kind) ? "\\theoremstyle{plain}" : "\\theoremstyle{remark}"}\\newtheorem${isCounted(kind) ? "" : "*"}{${kind.toLowerCase()}}{${kind}}`)] : [];
  const main = [
    ...(needsXeLatex ? ["% !TeX program = xelatex", "% This has letters that pdfLaTeX can't print. In Overleaf, open Menu and set Compiler to XeLaTeX."] : []),
    `\\documentclass[${page.font === "times" ? "12pt" : "11pt"},${page.paper === "letter" ? "letterpaper" : "a4paper"}${page.columns === 2 ? ",twocolumn" : ""}]{article}`,
    ...(needsXeLatex
      ? [
          "\\usepackage{fontspec}",
          "\\setmainfont{FreeSerif}[Extension=.otf,BoldFont=*Bold,ItalicFont=*Italic,BoldItalicFont=*BoldItalic]",
          ...(chinese ? ["\\usepackage{xeCJK}", "\\setCJKmainfont{FandolSong-Regular.otf}[BoldFont=FandolSong-Bold.otf,ItalicFont=FandolKai-Regular.otf]"] : []),
        ]
      : ["\\usepackage[utf8]{inputenc}", "\\usepackage[T1]{fontenc}", "\\usepackage{textcomp}", ...{ app: ["\\usepackage{lmodern}"], serif: ["\\usepackage{lmodern}"], times: ["\\usepackage{mathptmx}"], arial: ["\\usepackage[scaled]{helvet}", "\\renewcommand{\\familydefault}{\\sfdefault}"] }[page.font]]),
    `\\usepackage[margin=${MARGINS[page.margins]}mm]{geometry}`,
    "\\usepackage{amsmath,amssymb}",
    ...statements,
    "\\usepackage{graphicx,caption,longtable,wrapfig}",
    "\\usepackage{xcolor}",
    ...(page.spacing ? ["\\usepackage{setspace}", `\\setstretch{${page.spacing}}`] : []),
    "\\usepackage[normalem]{ulem}",
    "\\usepackage{enumitem}",
    "\\setlistdepth{9}",
    "\\renewlist{itemize}{itemize}{9}\\setlist[itemize]{label=\\textbullet}",
    "\\renewlist{enumerate}{enumerate}{9}\\setlist[enumerate]{label=\\arabic*.}",
    `\\usepackage[${numbered ? "numbers" : "round,authoryear"}]{natbib}`,
    "\\usepackage[hidelinks]{hyperref}",
    ...(page.sections ? [] : ["\\setcounter{secnumdepth}{0} % remove this line to number the sections"]),
    ...(page.header.trim() ? ["\\usepackage{fancyhdr}", "\\pagestyle{fancy}\\fancyhf{}", `\\fancyhead[R]{\\small ${escapeTex(page.header.trim())}}`, "\\fancyfoot[C]{\\thepage}", "\\renewcommand{\\headrulewidth}{0pt}", "\\fancypagestyle{plain}{}"] : []),
    ...(page.lineNumbers ? ["\\usepackage[mathlines]{lineno}", "\\linenumbers"] : []),
    "\\emergencystretch=2em",
    "",
    ...(title ? [`\\title{${title}}`, `\\author{${authors.join(" \\\\ ")}}`, "\\date{}"] : []),
    "\\begin{document}",
    ...(title ? ["\\maketitle"] : []),
    "",
    body,
    "",
    ...(cited.length ? [`\\bibliographystyle{${style === "ieee" ? "IEEEtranN" : numbered ? "unsrtnat" : "plainnat"}}`, "\\bibliography{references}"] : []),
    "\\end{document}",
    "",
  ].join("\n");
  return { files: { "main.tex": main, "references.bib": bib }, images: [...figureFiles(source, "figures").values()], needsXeLatex };
}
