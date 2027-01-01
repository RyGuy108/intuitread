/**
 * Plain text that may hold LaTeX, such as a title or an abstract from arXiv. It is not Markdown:
 * a "*" or "_" outside a formula is just that character, and "$5 and $10" is money.
 */
export type TextPiece = { kind: "text" | "math"; value: string };

const FORMULA = /\$\$([^$]+)\$\$|\$([^$]+)\$|\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]/g;

/** Whether what stands between two dollar signs is a formula rather than prose about prices. */
function isFormula(inner: string): boolean {
  if (/[\\^_{}]/.test(inner)) return true;
  if (/^\s|\s$/.test(inner)) return false;
  // "x", "n+1", "p < 0.05", "O(n)": short, and no ordinary word in it.
  return inner.length <= 40 && !/[A-Za-z]{4,}/.test(inner) && !/^[\d.,]+\s*[-–]?$/.test(inner);
}

/** The few text commands that authors leave in abstracts, as the characters they stand for. */
function plain(text: string): string {
  return text
    .replace(/\\(?:emph|textit|textbf|textsc|texttt|textrm|text|mbox)\{([^{}]*)\}/g, "$1")
    .replace(/\\([%&#_$])/g, "$1")
    .replace(/``/g, "“")
    .replace(/''/g, "”");
}

/**
 * Math written without dollar signs: a growth rate such as "O(log_k n)", or one letter with a
 * subscript or a power ("d_model", "n^2").
 */
const BARE =
  /(?<![\w\\$^])(?:[OΘΩ]\((?:[^()$\n]|\([^()$\n]*\)){1,60}\)|[A-Za-z][_^](?:\{[^{}\n]{1,20}\}|[A-Za-z]{1,6}(?![\w({])|\d{1,3}(?![\w({]))(?:[_^](?:\{[^{}\n]{1,20}\}|\w(?!\w)))?)/g;
const FUNCTIONS = new Set(["log", "ln", "exp", "min", "max"]);

/** Bare math as LaTeX, or null when the parentheses hold words. */
export function bareToLatex(bare: string): string | null {
  let prose = false;
  const latex = bare
    .replace(/sqrt\(([^()]*)\)|√\(([^()]*)\)/g, (_, a, b) => `\\sqrt{${a ?? b}}`)
    .replace(/√(\w)/g, "\\sqrt{$1}")
    .replace(/²/g, "^2")
    .replace(/³/g, "^3")
    .replace(/\s*[·×*]\s*/g, " \\cdot ")
    .replace(/Θ/g, "\\Theta")
    .replace(/Ω/g, "\\Omega")
    .replace(/([_^])([A-Za-z]{2,}|\d{2,})/g, (_, sign: string, word: string) => `${sign}{${/\d/.test(word) ? word : `\\text{${word}}`}}`)
    .replace(/(\\text\{[^}]*\}|\\[A-Za-z]+)|[A-Za-z]{2,}/g, (word: string, command?: string) => {
      if (command) return command;
      if (FUNCTIONS.has(word.toLowerCase())) return `\\${word.toLowerCase()}`;
      if (word.length > 3) prose = true;
      return word;
    });
  return prose ? null : latex;
}

function pushText(pieces: TextPiece[], text: string): void {
  let from = 0;
  const push = (value: string) => value && pieces.push({ kind: "text", value: plain(value) });
  for (const match of text.matchAll(BARE)) {
    const latex = bareToLatex(match[0]);
    if (latex === null) continue;
    push(text.slice(from, match.index));
    pieces.push({ kind: "math", value: latex });
    from = match.index + match[0].length;
  }
  push(text.slice(from));
}

/** Code, formulas, links and addresses in Markdown, which are left exactly as they are. */
const PROTECTED =
  /```[\s\S]*?(?:```|$)|`[^`\n]*`|\$\$[\s\S]*?\$\$|\$[^$\n]+\$|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|\[\[[^\]\n]*\]\]|\]\([^)\n]*\)|https?:\/\/\S+/g;

/** Markdown with its bare math put between dollar signs, so it is typeset like the rest. */
export function markBareMath(markdown: string): string {
  const mark = (text: string) =>
    text.replace(BARE, (bare) => {
      const latex = bareToLatex(bare);
      return latex === null ? bare : `$${latex}$`;
    });
  let out = "";
  let from = 0;
  for (const match of markdown.matchAll(PROTECTED)) {
    out += mark(markdown.slice(from, match.index)) + match[0];
    from = match.index + match[0].length;
  }
  return out + mark(markdown.slice(from));
}

export function splitMath(text: string): TextPiece[] {
  const pieces: TextPiece[] = [];
  let from = 0;
  const push = (value: string) => pushText(pieces, value);
  FORMULA.lastIndex = 0;
  for (let match = FORMULA.exec(text); match; match = FORMULA.exec(text)) {
    const dollars = match[1] ?? match[2];
    const inner = dollars ?? match[3] ?? match[4];
    // An escaped dollar opens nothing, and a rejected pair's second sign may open the next one.
    if (dollars !== undefined && (text[match.index - 1] === "\\" || !isFormula(inner))) {
      FORMULA.lastIndex = match.index + 1;
      continue;
    }
    push(text.slice(from, match.index));
    pieces.push({ kind: "math", value: inner.trim() });
    from = match.index + match[0].length;
  }
  push(text.slice(from));
  return pieces;
}

/**
 * Puts a formula between double dollar signs that has a line to itself on lines of its own. Written
 * as "$$x$$" on one line, Markdown takes it for a formula within a sentence and draws it small.
 */
export function displayMath(markdown: string): string {
  let fenced = false;
  return markdown
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
      const [, before, formula] = (!fenced && /^((?:\s|>)*)\$\$(.+?)\$\$\s*$/.exec(line)) || [];
      return formula && !formula.includes("$$") ? `${before}$$\n${before}${formula.trim()}\n${before}$$` : line;
    })
    .join("\n");
}
