/** How a summary begins, as one line of plain text: its Markdown marks are left out. */
export function summaryLine(markdown: string): string {
  return markdown
    .replace(/\[\[([^[\]|\n]+?)(?:\|([^[\]\n]+?))?\]\]/g, (_, target: string, label?: string) => label ?? target)
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
    .split("\n")
    .map((line) =>
      line
        .replace(/^\s*(?:>\s*)*(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)?/, "")
        .replace(/^\s*(?:[-*_]\s*){3,}$/, "")
        .replace(/(\*\*|__|~~)(?=\S)(.+?)\1/g, "$2")
        .replace(/(?<![\w*])\*(?=[^\s*])([^*]+?)\*(?![\w*])/g, "$1")
        .trim(),
    )
    .filter(Boolean)
    .join(" ");
}
