/** Equations as Word keeps them (OMML), so that they can be edited there and in Google Docs. */
import katex from "katex";

interface Element {
  tag: string;
  attrs: Record<string, string>;
  children: Element[];
  text: string;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decoded = (text: string) =>
  text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (whole, hex: string, code: string, name: string) =>
    hex ? String.fromCodePoint(parseInt(hex, 16)) : code ? String.fromCodePoint(Number(code)) : (ENTITIES[name] ?? whole),
  );
const escaped = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Reads KaTeX's own MathML, which is always well formed. */
function parse(xml: string): Element {
  const root: Element = { tag: "", attrs: {}, children: [], text: "" };
  const open = [root];
  for (const [, close, tag, attrs, empty, text] of xml.matchAll(/<(\/?)([\w:]+)((?:\s+[\w:-]+="[^"]*")*)\s*(\/?)>|([^<]+)/g)) {
    const parent = open[open.length - 1];
    if (text !== undefined) parent.text += decoded(text);
    else if (close) open.pop();
    else {
      const element: Element = { tag, attrs: {}, children: [], text: "" };
      for (const [, name, value] of (attrs ?? "").matchAll(/([\w:-]+)="([^"]*)"/g)) element.attrs[name] = decoded(value);
      parent.children.push(element);
      if (!empty) open.push(element);
    }
  }
  return root;
}

const SCRIPTS: Record<string, string> = {
  "double-struck": '<m:scr m:val="double-struck"/>',
  script: '<m:scr m:val="script"/>',
  fraktur: '<m:scr m:val="fraktur"/>',
  "sans-serif": '<m:scr m:val="sans-serif"/>',
  monospace: '<m:scr m:val="monospace"/>',
};

function run(text: string, style: "p" | "i" | "b" | "bi", script = ""): string {
  const words = text.replace(/[\u2061-\u2064\u200b]/g, "");
  return words && `<m:r><m:rPr>${script}<m:sty m:val="${style}"/></m:rPr><m:t xml:space="preserve">${escaped(words)}</m:t></m:r>`;
}

function letters({ tag, attrs, text }: Element): string {
  const variant = attrs.mathvariant ?? "";
  const script = Object.entries(SCRIPTS).find(([name]) => variant.includes(name))?.[1] ?? "";
  const bold = variant.includes("bold");
  const italic = variant ? variant.includes("italic") : tag === "mi" && [...text].length === 1;
  return run(text, bold ? (italic ? "bi" : "b") : italic ? "i" : "p", script);
}

const NARY = /^[∑∏∐∫∬∭∮∯∰⋃⋂⋁⋀⨁⨂⨀⨄⨆]$/;
/** Where what a sum is taken over ends. */
const RELATION = /^[=≠<>≤≥≈≡≅∼≃∝→←⇒⇐⇔↦∈∉⊂⊆≪≫,;:]$/;
const ACCENTS: Record<string, string> = {
  "^": "\u0302", "ˆ": "\u0302", "~": "\u0303", "˜": "\u0303", "˙": "\u0307", "¨": "\u0308", "ˇ": "\u030c", "˘": "\u0306",
  "ˊ": "\u0301", "´": "\u0301", "ˋ": "\u0300", "`": "\u0300", "⃗": "\u20d7", "→": "\u20d7", "˚": "\u030a",
}; // prettier-ignore

/** Past the wrappers that say nothing about what is in them. */
function bare(element: Element): Element {
  let now = element;
  while (["mrow", "mstyle", "mpadded"].includes(now.tag) && now.children.length === 1) now = now.children[0];
  return now;
}

const wrap = (tag: string, inner: string) => `<m:${tag}>${inner}</m:${tag}>`;
const part = (tag: string, element: Element | undefined) => wrap(tag, element ? one(element) : "");

/** Letters of one upright word, such as "softmax", which KaTeX writes one by one. */
function words(elements: Element[]): Element[] {
  const joined: Element[] = [];
  for (const element of elements) {
    const last = joined[joined.length - 1];
    const upright = (each: Element | undefined) => each?.tag === "mi" && each.attrs.mathvariant === "normal" && /^[a-z]+$/i.test(each.text);
    if (upright(element) && upright(last)) joined[joined.length - 1] = { ...last, text: last.text + element.text };
    else joined.push(element);
  }
  return joined;
}

function row(all: Element[]): string {
  const elements = words(all);
  let out = "";
  for (let index = 0; index < elements.length; index += 1) {
    const element = elements[index];
    const base = bare(element.children[0] ?? element);
    const limits = { munderover: [1, 2], msubsup: [1, 2], munder: [1, 0], msub: [1, 0], mover: [0, 1], msup: [0, 1] }[element.tag];
    if (limits && base.tag === "mo" && NARY.test(base.text)) {
      let end = index + 1;
      while (end < elements.length && !(elements[end].tag === "mo" && RELATION.test(elements[end].text))) end += 1;
      const [sub, sup] = limits;
      const above = element.tag.startsWith("mu") || element.tag === "mover";
      out +=
        `<m:nary><m:naryPr><m:chr m:val="${base.text}"/><m:limLoc m:val="${above ? "undOvr" : "subSup"}"/>` +
        `${sub ? "" : '<m:subHide m:val="1"/>'}${sup ? "" : '<m:supHide m:val="1"/>'}</m:naryPr>` +
        `${part("sub", element.children[sub || -1])}${part("sup", element.children[sup || -1])}${wrap("e", row(elements.slice(index + 1, end)))}</m:nary>`;
      index = end - 1;
    } else out += one(element);
  }
  return out;
}

/** What \left and \right put around, with the fences growing along. */
function fenced(children: Element[]): string | null {
  const [first, last] = [children[0], children[children.length - 1]];
  const fence = (element: Element) => element.tag === "mo" && element.attrs.fence === "true";
  if (children.length < 2 || !fence(first) || !fence(last)) return null;
  const parts: Element[][] = [[]];
  let bar = "|";
  for (const child of children.slice(1, -1)) {
    if (fence(child)) {
      bar = child.text;
      parts.push([]);
    } else parts[parts.length - 1].push(child);
  }
  const mark = (name: string, { text }: Element) => `<m:${name} m:val="${escaped(text === "." ? "" : text)}"/>`;
  return `<m:d><m:dPr>${mark("begChr", first)}<m:sepChr m:val="${escaped(bar)}"/>${mark("endChr", last)}</m:dPr>${parts.map((each) => wrap("e", row(each))).join("")}</m:d>`;
}

function table({ children, attrs }: Element): string {
  const rows = children.map((each) => each.children);
  const columns = Math.max(1, ...rows.map((cells) => cells.length));
  const sides = (attrs.columnalign ?? "").split(/\s+/);
  const column = (index: number) =>
    `<m:mc><m:mcPr><m:count m:val="1"/><m:mcJc m:val="${["left", "right"].includes(sides[index]) ? sides[index] : "center"}"/></m:mcPr></m:mc>`;
  const cells = (row: Element[]) => Array.from({ length: columns }, (_, index) => part("e", row[index])).join("");
  return `<m:m><m:mPr><m:mcs>${Array.from({ length: columns }, (_, index) => column(index)).join("")}</m:mcs></m:mPr>${rows.map((row) => wrap("mr", cells(row))).join("")}</m:m>`;
}

function one(element: Element): string {
  const { tag, children, text, attrs } = element;
  const [a, b, c] = children;
  switch (tag) {
    case "mi":
    case "mn":
    case "mo":
      return letters(element);
    case "mtext":
      return text && `<m:r><m:rPr><m:nor/></m:rPr><m:t xml:space="preserve">${escaped(text)}</m:t></m:r>`;
    case "mspace": {
      const width = parseFloat(attrs.width ?? "0");
      return width >= 0.9 ? run("\u2003".repeat(Math.min(4, Math.round(width))), "p") : width > 0.1 ? run("\u2009", "p") : "";
    }
    case "annotation":
    case "mphantom":
      return "";
    case "mfrac":
      return `<m:f>${parseFloat(attrs.linethickness ?? "1") === 0 ? '<m:fPr><m:type m:val="noBar"/></m:fPr>' : ""}${part("num", a)}${part("den", b)}</m:f>`;
    case "msqrt":
      return `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/>${wrap("e", row(children))}</m:rad>`;
    case "mroot":
      return `<m:rad>${part("deg", b)}${part("e", a)}</m:rad>`;
    case "msub":
      return `<m:sSub>${part("e", a)}${part("sub", b)}</m:sSub>`;
    case "msup":
      return `<m:sSup>${part("e", a)}${part("sup", b)}</m:sSup>`;
    case "msubsup":
      return `<m:sSubSup>${part("e", a)}${part("sub", b)}${part("sup", c)}</m:sSubSup>`;
    case "munder":
      return `<m:limLow>${part("e", a)}${part("lim", b)}</m:limLow>`;
    case "mover": {
      const mark = bare(b);
      if (mark.tag === "mo" && /^[ˉ¯‾―]$/.test(mark.text)) return `<m:bar><m:barPr><m:pos m:val="top"/></m:barPr>${part("e", a)}</m:bar>`;
      if (mark.tag === "mo" && ACCENTS[mark.text]) return `<m:acc><m:accPr><m:chr m:val="${ACCENTS[mark.text]}"/></m:accPr>${part("e", a)}</m:acc>`;
      return `<m:limUpp>${part("e", a)}${part("lim", b)}</m:limUpp>`;
    }
    case "munderover":
      return `<m:limUpp>${wrap("e", `<m:limLow>${part("e", a)}${part("lim", b)}</m:limLow>`)}${part("lim", c)}</m:limUpp>`;
    case "mtable":
      return table(element);
    case "menclose":
      return /box/.test(attrs.notation ?? "") ? `<m:borderBox>${wrap("e", row(children))}</m:borderBox>` : row(children);
    default:
      return fenced(children) ?? row(children);
  }
}

const W = 'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"';

/** An equation as OMML, or null when it can't be read. */
export function latexToOmml(latex: string, display: boolean): string | null {
  try {
    const math = katex.renderToString(latex, { output: "mathml", displayMode: display, throwOnError: true, strict: false });
    const inner = `<m:oMath${display ? "" : ` ${W}`}>${one(parse(math))}</m:oMath>`;
    return display ? `<m:oMathPara ${W}>${inner}</m:oMathPara>` : inner;
  } catch {
    return null;
  }
}
