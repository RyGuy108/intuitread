/**
 * A Word file as a notebook: its words and their looks, headings, lists, tables, pictures, footnotes,
 * equations and tracked changes, which become suggested edits. It is read in the browser. What a
 * notebook has no place for, such as text boxes, headers and comments, is left out.
 */
import type { JSONContent } from "@tiptap/core";
import { strFromU8, unzipSync } from "fflate";

import { ADD, DELETE } from "./notebook-suggest";

const MOST_BYTES = 50 * 1024 * 1024;
/** What may come out of it: a small file can unpack into an endless one. */
const MOST_UNPACKED = 300 * 1024 * 1024;

export interface FromWord {
  title: string;
  doc: JSONContent;
  /** How many comments it had, which stay behind. */
  comments: number;
  /** How many pictures could not be taken along. */
  lost: number;
}
/** Keeps a picture, and gives what its node holds. */
export type KeepPicture = (data: Uint8Array, type: string, name: string) => Promise<Record<string, unknown>>;

type Mark = NonNullable<JSONContent["marks"]>[number];

const kids = (node: Element | null | undefined, name?: string) => [...(node?.children ?? [])].filter((each) => !name || each.localName === name);
const kid = (node: Element | null | undefined, name: string) => kids(node, name)[0] as Element | undefined;
const val = (node: Element | null | undefined, name = "val") => (node ? ([...node.attributes].find((each) => each.localName === name)?.value ?? null) : null);
/** "<w:b/>" is on, "<w:b w:val="0"/>" is off. */
const isOn = (node: Element | undefined) => !!node && !/^(?:0|false|off|none)$/i.test(val(node) ?? "1");
const inside = (node: Element, name: string) => [...node.getElementsByTagName("*")].filter((each) => each.localName === name);

const TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

// Equations -------------------------------------------------------------------

const SIGNS: Record<string, string> = { "∑": "\\sum", "∏": "\\prod", "∫": "\\int", "∬": "\\iint", "∮": "\\oint", "⋃": "\\bigcup", "⋂": "\\bigcap" };
const ACCENTS: Record<string, string> = { "̂": "\\hat", "̃": "\\tilde", "̅": "\\bar", "̄": "\\bar", "⃗": "\\vec", "̇": "\\dot", "̈": "\\ddot" };
const TEX_SPECIAL = /[%#&_$]/g;
const FUNCTIONS = /^(?:sin|cos|tan|log|ln|exp|max|min|lim|sup|inf|det|arg|dim|ker|gcd|Pr)$/;

/** An equation of Word as LaTeX. */
export function ommlToLatex(node: Element): string {
  const of = (name: string) => inner(kid(node, name));
  const inner = (each: Element | undefined) => (each ? kids(each).map(ommlToLatex).join("") : "");
  switch (node.localName) {
    case "r": {
      const words = kids(node, "t").map((each) => each.textContent ?? "").join("");
      const text = [...words.replace(TEX_SPECIAL, "\\$&")].map((sign) => (SIGNS[sign] ? `${SIGNS[sign]} ` : sign)).join("");
      return isOn(kid(kid(node, "rPr"), "nor")) && /\p{L}{2}/u.test(words) ? `\\text{${text}}` : text;
    }
    case "f": {
      const plain = val(kid(kid(node, "fPr"), "type")) === "noBar";
      return plain ? `\\binom{${of("num")}}{${of("den")}}` : `\\frac{${of("num")}}{${of("den")}}`;
    }
    case "sSup":
      return `{${of("e")}}^{${of("sup")}}`;
    case "sSub":
      return `{${of("e")}}_{${of("sub")}}`;
    case "sSubSup":
      return `{${of("e")}}_{${of("sub")}}^{${of("sup")}}`;
    case "sPre":
      return `{}_{${of("sub")}}^{${of("sup")}}{${of("e")}}`;
    case "rad":
      return of("deg") ? `\\sqrt[${of("deg")}]{${of("e")}}` : `\\sqrt{${of("e")}}`;
    case "nary": {
      const sign = val(kid(kid(node, "naryPr"), "chr")) ?? "∫";
      return `${SIGNS[sign] ?? sign}${of("sub") && `_{${of("sub")}}`}${of("sup") && `^{${of("sup")}}`} ${of("e")}`;
    }
    case "d": {
      const held = kid(node, "dPr");
      const [open, close, between] = [val(kid(held, "begChr")) ?? "(", val(kid(held, "endChr")) ?? ")", val(kid(held, "sepChr")) ?? "|"];
      const fence = (sign: string) => ({ "{": "\\{", "}": "\\}", "": ".", "‖": "\\|", "⟨": "\\langle ", "⟩": "\\rangle ", "⌊": "\\lfloor ", "⌋": "\\rfloor ", "⌈": "\\lceil ", "⌉": "\\rceil " })[sign] ?? sign;
      return `\\left${fence(open)}${kids(node, "e").map(inner).join(` ${between} `)}\\right${fence(close)}`;
    }
    case "func": {
      const name = of("fName").trim();
      return `${FUNCTIONS.test(name.replace(/^\\text\{(.*)\}$/, "$1")) ? `\\${name.replace(/^\\text\{(.*)\}$/, "$1")}` : name} ${of("e")}`;
    }
    case "limLow":
      return FUNCTIONS.test(of("e").replace(/^\\text\{(.*)\}$/, "$1")) ? `\\${of("e").replace(/^\\text\{(.*)\}$/, "$1")}_{${of("lim")}}` : `\\underset{${of("lim")}}{${of("e")}}`;
    case "limUpp":
      return `\\overset{${of("lim")}}{${of("e")}}`;
    case "acc":
      return `${ACCENTS[val(kid(kid(node, "accPr"), "chr")) ?? "̂"] ?? "\\hat"}{${of("e")}}`;
    case "bar":
      return val(kid(kid(node, "barPr"), "pos")) === "top" ? `\\overline{${of("e")}}` : `\\underline{${of("e")}}`;
    case "m":
      return `\\begin{matrix}${kids(node, "mr").map((row) => kids(row, "e").map(inner).join(" & ")).join(" \\\\ ")}\\end{matrix}`;
    case "eqArr":
      return `\\begin{aligned}${kids(node, "e").map(inner).join(" \\\\ ")}\\end{aligned}`;
    default:
      return /Pr$/.test(node.localName) ? "" : inner(node);
  }
}

// The file --------------------------------------------------------------------

interface ListLevel {
  ordered: boolean;
  start: number;
}
interface Item extends ListLevel {
  level: number;
  /** Which list of Word's it is in. */
  list: string;
}

class WordFile {
  private files: Record<string, Uint8Array>;
  private links: Map<string, string>;
  private styles = new Map<string, { name: string; props: Element | undefined; basedOn: string | null; run: Element | undefined }>();
  private lists = new Map<string, Map<number, ListLevel>>();
  private notes = new Map<string, string>();
  private kept = new Map<string, Promise<Record<string, unknown> | null>>();
  comments = 0;
  lost = 0;
  title = "";

  constructor(
    data: Uint8Array,
    private keep: KeepPicture,
  ) {
    let size = 0;
    this.files = unzipSync(data, {
      filter: ({ name, originalSize }) => {
        if (!/^word\/(?:document|styles|numbering|footnotes|endnotes|comments)\.xml$|^word\/_rels\/document\.xml\.rels$|^word\/media\//.test(name)) return false;
        size += originalSize;
        if (size > MOST_UNPACKED) throw new Error("This Word file is too large to open here.");
        return true;
      },
    });
    this.links = new Map(kids(this.xml("word/_rels/document.xml.rels")).map((each) => [val(each, "Id") ?? "", val(each, "Target") ?? ""]));
    for (const each of kids(this.xml("word/styles.xml"), "style")) this.styles.set(val(each, "styleId") ?? "", { name: (val(kid(each, "name")) ?? "").toLowerCase(), props: kid(each, "pPr"), basedOn: val(kid(each, "basedOn")), run: kid(each, "rPr") });
    const numbering = this.xml("word/numbering.xml");
    const kinds = new Map(
      kids(numbering, "abstractNum").map((each) => [
        val(each, "abstractNumId"),
        new Map(kids(each, "lvl").map((level) => [Number(val(level, "ilvl")), { ordered: !/^(?:bullet|none)$/.test(val(kid(level, "numFmt")) ?? "decimal"), start: Number(val(kid(level, "start")) ?? 1) }])),
      ]),
    );
    for (const each of kids(numbering, "num")) this.lists.set(val(each, "numId") ?? "", kinds.get(val(kid(each, "abstractNumId"))) ?? new Map());
    for (const [file, name] of [["footnotes", "footnote"], ["endnotes", "endnote"]])
      for (const each of kids(this.xml(`word/${file}.xml`), name)) this.notes.set(`${name}${val(each, "id")}`, kids(each, "p").map((p) => inside(p, "t").map((t) => t.textContent).join("")).join(" ").trim());
    this.comments = kids(this.xml("word/comments.xml"), "comment").length;
  }

  private xml(name: string): Element | null {
    const file = this.files[name];
    if (!file) return null;
    const { documentElement } = new DOMParser().parseFromString(strFromU8(file), "application/xml");
    return documentElement.getElementsByTagName("parsererror").length || documentElement.localName === "parsererror" ? null : documentElement;
  }

  async read(): Promise<JSONContent[]> {
    const body = kid(this.xml("word/document.xml"), "body");
    if (!body) throw new Error("This isn’t a Word file that can be read. Save it as .docx in Word and try again.");
    return this.blocks(body);
  }

  /** A style with those it is based on. */
  private *stylesOf(id: string | null) {
    for (let at = id, seen = 0; at && seen < 20; seen += 1) {
      const style = this.styles.get(at);
      if (!style) return;
      yield style;
      at = style.basedOn;
    }
  }

  private async blocks(parent: Element): Promise<JSONContent[]> {
    const out: JSONContent[] = [];
    /** The lists that are open, the outermost first. */
    let open: Array<{ item: Item; node: JSONContent }> = [];
    for (const each of kids(parent)) {
      if (each.localName === "tbl") {
        open = [];
        const table = await this.table(each);
        if (table) out.push(table);
      } else if (each.localName === "sdt") {
        open = [];
        out.push(...(await this.blocks(kid(each, "sdtContent") ?? each)));
      } else if (each.localName === "p") {
        const { nodes, item } = await this.paragraph(each);
        if (!item) {
          open = [];
          out.push(...nodes);
          continue;
        }
        while (open.length && (open.at(-1)!.item.level > item.level || (open.at(-1)!.item.level === item.level && (open.at(-1)!.item.list !== item.list || open.at(-1)!.item.ordered !== item.ordered)))) open.pop();
        let last = open.at(-1);
        if (!last || last.item.level < item.level) {
          const node: JSONContent = item.ordered ? { type: "orderedList", attrs: { start: item.start }, content: [] } : { type: "bulletList", content: [] };
          if (last) last.node.content!.at(-1)!.content!.push(node);
          else out.push(node);
          last = { item, node };
          open.push(last);
        }
        // An item begins with a paragraph.
        last.node.content!.push({ type: "listItem", content: nodes[0]?.type === "paragraph" ? nodes : [{ type: "paragraph" }, ...nodes] });
      }
    }
    return out;
  }

  private async table(table: Element): Promise<JSONContent | null> {
    /** The cells that go on further down, by their column. */
    const reach = new Map<number, JSONContent>();
    const rows: JSONContent[] = [];
    for (const row of kids(table, "tr")) {
      const cells: JSONContent[] = [];
      let column = 0;
      const heads = isOn(kid(kid(row, "trPr"), "tblHeader"));
      for (const cell of kids(row, "tc")) {
        const props = kid(cell, "tcPr");
        const colspan = Math.max(1, Number(val(kid(props, "gridSpan")) ?? 1));
        const merge = kid(props, "vMerge");
        const above = reach.get(column);
        if (merge && (val(merge) ?? "continue") === "continue" && above) above.attrs!.rowspan += 1;
        else {
          const content = (await this.blocks(cell)).map((each) => (each.type === "pageBreak" ? { type: "paragraph" } : each));
          const made: JSONContent = { type: heads ? "tableHeader" : "tableCell", attrs: { colspan, rowspan: 1, colwidth: null }, content: content.length ? content : [{ type: "paragraph" }] };
          cells.push(made);
          if (merge) reach.set(column, made);
          else reach.delete(column);
        }
        column += colspan;
      }
      // A row whose every cell goes on from above would have none.
      if (cells.length) rows.push({ type: "tableRow", content: cells });
      else for (const cell of new Set(reach.values())) cell.attrs!.rowspan -= 1;
    }
    return rows.length ? { type: "table", content: rows } : null;
  }

  private async paragraph(p: Element): Promise<{ nodes: JSONContent[]; item: Item | null }> {
    const props = kid(p, "pPr");
    const styles = [...this.stylesOf(val(kid(props, "pStyle")))];
    const names = styles.map(({ name }) => name);
    const first = (name: string) => kid(props, name) ?? styles.map((style) => kid(style.props, name)).find(Boolean);
    const line = await this.line(p, []);
    const level = names.map((name) => /^heading (\d)/.exec(name)?.[1]).find(Boolean) ?? (/^\d$/.test(val(first("outlineLvl")) ?? "") && Number(val(first("outlineLvl"))) < 6 ? String(Number(val(first("outlineLvl"))) + 1) : undefined);
    const text = line.map((each) => each.text ?? "").join("").trim();
    if (names.includes("title") && text && !this.title) {
      this.title = text;
      return { nodes: [], item: null };
    }
    const align = { center: "center", right: "right", end: "right", both: "justify" }[val(first("jc")) ?? ""] ?? null;
    const attrs = align ? { align } : {};
    const held = first("numPr");
    const list = val(kid(held, "numId"));
    const depth = Math.min(8, Number(val(kid(held, "ilvl")) ?? 0));
    const item = !level && held && list && list !== "0" ? { level: depth, list, ...(this.lists.get(list)?.get(depth) ?? { ordered: false, start: 1 }) } : null;

    // What stands by itself in a notebook breaks the paragraph it is in.
    const nodes: JSONContent[] = [];
    let words: JSONContent[] = [];
    const end = () => {
      while (words[0]?.type === "hardBreak") words.shift();
      while (words.at(-1)?.type === "hardBreak") words.pop();
      if (words.some(({ type, text }) => type !== "text" || text?.trim())) nodes.push(level ? { type: "heading", attrs: { ...attrs, level: Math.min(3, Number(level)) }, content: words } : { type: "paragraph", attrs, content: words });
      words = [];
    };
    for (const each of line) {
      if (each.type === "image" || each.type === "pageBreak" || each.type === "blockMath") {
        end();
        nodes.push(each);
      } else words.push(each);
    }
    end();
    if (names.some((name) => name === "quote" || name === "intense quote")) return { nodes: nodes.length ? [{ type: "blockquote", content: nodes }] : [], item: null };
    return { nodes, item };
  }

  private async line(parent: Element, marks: Mark[], field: { skip: boolean } = { skip: false }): Promise<JSONContent[]> {
    const out: JSONContent[] = [];
    for (const each of kids(parent)) {
      const date = () => ({ at: /^\d{4}-\d\d-\d\d/.exec(val(each, "date") ?? "")?.[0] ?? null });
      switch (each.localName) {
        case "r":
          out.push(...(await this.run(each, marks, field)));
          break;
        case "hyperlink": {
          const href = this.links.get(val(each, "id") ?? "");
          out.push(...(await this.line(each, href && /^(?:https?|mailto):/i.test(href) ? [...marks, { type: "link", attrs: { href } }] : marks, field)));
          break;
        }
        case "ins":
        case "moveTo":
          out.push(...(await this.line(each, [...marks, { type: ADD, attrs: date() }], field)));
          break;
        case "del":
        case "moveFrom":
          out.push(...(await this.line(each, [...marks.filter(({ type }) => type !== ADD), { type: DELETE, attrs: date() }], field)));
          break;
        case "oMathPara":
          for (const math of kids(each, "oMath")) out.push({ type: "blockMath", attrs: { latex: ommlToLatex(math).trim() } });
          break;
        case "oMath": {
          const latex = ommlToLatex(each).trim();
          if (latex) out.push({ type: "inlineMath", attrs: { latex } });
          break;
        }
        case "sdt":
          out.push(...(await this.line(kid(each, "sdtContent") ?? each, marks, field)));
          break;
        case "smartTag":
        case "fldSimple":
          out.push(...(await this.line(each, marks, field)));
      }
    }
    return out;
  }

  private async run(run: Element, marks: Mark[], field: { skip: boolean }): Promise<JSONContent[]> {
    const props = kid(run, "rPr");
    const styled = [...this.stylesOf(val(kid(props, "rStyle")))].map(({ run }) => run);
    const first = (name: string) => kid(props, name) ?? styled.map((style) => kid(style, name)).find(Boolean);
    const looks: Mark[] = [];
    if (isOn(first("b"))) looks.push({ type: "bold" });
    if (isOn(first("i"))) looks.push({ type: "italic" });
    // A link is underlined by itself.
    if (isOn(first("u")) && !marks.some(({ type }) => type === "link")) looks.push({ type: "underline" });
    if (isOn(first("strike"))) looks.push({ type: "strike" });
    const raised = val(first("vertAlign"));
    if (raised === "superscript" || raised === "subscript") looks.push({ type: raised });
    const all = [...marks, ...looks];
    const text = (words: string): JSONContent => ({ type: "text", text: words, ...(all.length ? { marks: all } : {}) });
    const out: JSONContent[] = [];
    for (const each of kids(run)) {
      // The code of a field, such as a number that Word counts, is not what it shows.
      if (each.localName === "fldChar") field.skip = val(each, "fldCharType") === "begin";
      if (field.skip) continue;
      switch (each.localName) {
        case "t":
        case "delText":
          if (each.textContent) out.push(text(each.textContent));
          break;
        case "tab":
          out.push(text(" "));
          break;
        case "noBreakHyphen":
          out.push(text("‑"));
          break;
        case "br":
          out.push(val(each, "type") === "page" ? { type: "pageBreak" } : { type: "hardBreak" });
          break;
        case "footnoteReference":
        case "endnoteReference": {
          const words = this.notes.get(`${each.localName.replace("Reference", "")}${val(each, "id")}`);
          if (words) out.push({ type: "footnote", attrs: { text: words } });
          break;
        }
        case "drawing":
        case "pict":
          out.push(...(await this.pictures(each)));
          break;
        case "AlternateContent":
          for (const drawing of inside(kid(each, "Choice") ?? each, "drawing")) out.push(...(await this.pictures(drawing)));
      }
    }
    return out;
  }

  private async pictures(drawing: Element): Promise<JSONContent[]> {
    const out: JSONContent[] = [];
    const alt = val(inside(drawing, "docPr")[0], "descr") ?? "";
    for (const each of [...inside(drawing, "blip"), ...inside(drawing, "imagedata")]) {
      const target = this.links.get(val(each, "embed") ?? val(each, "id") ?? "") ?? "";
      const path = target.startsWith("/") ? target.slice(1) : `word/${target}`;
      const type = TYPES[/\.(\w+)$/.exec(path)?.[1].toLowerCase() ?? ""];
      const data = this.files[path];
      let held = this.kept.get(path);
      if (!held) {
        held = type && data ? this.keep(data, type, path.split("/").at(-1)!).catch(() => null) : Promise.resolve(null);
        this.kept.set(path, held);
      }
      const attrs = await held;
      if (attrs) out.push({ type: "image", attrs: { ...attrs, alt: alt || (attrs.alt ?? "") } });
      else this.lost += 1;
    }
    return out;
  }
}

export async function fromWord(data: Uint8Array, keep: KeepPicture): Promise<FromWord> {
  if (data.length > MOST_BYTES) throw new Error("A Word file can be 50 MB at most.");
  let file: WordFile;
  try {
    file = new WordFile(data, keep);
  } catch (caught) {
    if (caught instanceof Error && caught.message.startsWith("This Word")) throw caught;
    throw new Error("This isn’t a Word file that can be read. Save it as .docx in Word and try again.");
  }
  const content = await file.read();
  return { title: file.title, doc: { type: "doc", content: content.length ? content : [{ type: "paragraph" }] }, comments: file.comments, lost: file.lost };
}
