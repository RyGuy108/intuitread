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

export function splitMath(text: string): TextPiece[] {
  const pieces: TextPiece[] = [];
  let from = 0;
  const push = (value: string) => value && pieces.push({ kind: "text", value: plain(value) });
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
