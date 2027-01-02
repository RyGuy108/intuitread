import katex from "katex";

import { escapeHtml } from "./copy";
import { FONTS, MARGINS, PAPERS, type PageSetup } from "./notebook-format";
import { inDesktopApp } from "./windows";

/** Pages for printing or a PDF: the writing alone, in black on white, whatever the app looks like. */
const PRINTED = `
html { background: #fff; }
body { margin: 0; color: #000; background: #fff; font: 11pt/1.5 "Source Serif 4", "Source Serif 4 Variable", Georgia, "Times New Roman", serif; }
h1 { font-size: 20pt; line-height: 1.2; margin: 0 0 14pt; }
h2 { font-size: 14.5pt; line-height: 1.25; margin: 18pt 0 6pt; }
h3 { font-size: 12pt; margin: 14pt 0 4pt; }
h4 { font-size: 11pt; font-style: italic; margin: 12pt 0 4pt; }
h1, h2, h3, h4 { break-after: avoid; }
p { margin: 0 0 8pt; orphans: 3; widows: 3; }
a { color: inherit; text-decoration: none; }
blockquote { margin: 0 0 10pt !important; padding-left: 12pt; border-left: 2pt solid #bbb; }
blockquote p:last-child, li p:last-child, td p:last-child, th p:last-child { margin-bottom: 0; }
ul, ol { margin: 0 0 8pt; padding-left: 20pt; }
li { margin-bottom: 3pt; }
figure { break-inside: avoid; text-align: center; margin: 12pt 0 !important; }
figure p { margin-bottom: 4pt; font-size: 9.5pt; }
figure[data-stand] { text-align: inherit; }
figure[data-stand="wrapLeft"] { margin: 2pt 14pt 8pt 0 !important; }
figure[data-stand="wrapRight"] { margin: 2pt 0 8pt 14pt !important; }
figure[data-stand^="wrap"] img { width: 100%; }
table, hr, .footnote, .contents { clear: both; }
.contents { margin: 0 0 12pt; }
.statement { margin: 0 0 10pt; }
.contents p { margin: 0 0 3pt; }
.authors { margin: -6pt 0 16pt; }
img { max-width: 100%; max-height: 190mm; height: auto; }
table { width: 100%; margin: 0 0 10pt; border-collapse: collapse; }
th, td { border: 0.5pt solid #888; padding: 3pt 5pt; text-align: left; vertical-align: top; }
tr { break-inside: avoid; }
.tableCaption { margin-bottom: 4pt; font-size: 9.5pt; break-after: avoid; }
pre { white-space: pre-wrap; font: 9.5pt/1.4 ui-monospace, Menlo, Consolas, monospace; }
code { font: 0.9em ui-monospace, Menlo, Consolas, monospace; }
hr { border: 0; border-top: 0.5pt solid #888; margin: 12pt 0; }
.references p { padding-left: 18pt; text-indent: -18pt; font-size: 10pt; }
.footnote { margin-bottom: 3pt; font-size: 9.5pt; }
sup { font-size: 0.7em; line-height: 0; }
.numbered { position: relative; }
.numbered > span:last-child { position: absolute; top: 50%; right: 0; transform: translateY(-50%); }
.katex-display { margin: 8pt 0; break-inside: avoid; }
`;

/** What the writer chose for the pages. */
export function pageRules({ font, spacing, paper, margins, pageNumbers, columns, header }: PageSetup): string {
  const { width, height } = PAPERS[paper];
  const family = { app: "", serif: "", times: FONTS.times.css, arial: FONTS.arial.css }[font];
  return [
    `@page { size: ${width}mm ${height}mm; margin: ${MARGINS[margins]}mm;${header.trim() ? ` @top-right { content: "${header.trim().replace(/[\\"\n<]/g, (sign) => `\\${sign.charCodeAt(0).toString(16)} `)}"; font: 9pt "Times New Roman", serif; }` : ""}${pageNumbers ? ' @bottom-center { content: counter(page); font: 9.5pt "Times New Roman", serif; }' : ""} }`,
    family && `body { font-family: ${family}; }`,
    font === "times" && "body { font-size: 12pt; }",
    columns === 2 && "body { columns: 2; column-gap: 7mm; } h1, .authors { column-span: all; }",
    spacing && `body { line-height: ${spacing * 1.15}; }`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** The app's own rules for equations and for the fonts, which the printed page needs too. */
function sharedRules(): string {
  const rules: string[] = [];
  for (const sheet of document.styleSheets) {
    try {
      for (const { cssText } of sheet.cssRules) {
        if (!/katex|KaTeX|@font-face[^}]*Source Serif/i.test(cssText)) continue;
        rules.push(cssText.replace(/url\("?([^")]+)"?\)/g, (_, address: string) => `url("${new URL(address, sheet.href ?? document.baseURI).href}")`));
      }
    } catch {
      // Another site's stylesheet, such as an extension's, can't be read.
    }
  }
  return rules.join("\n");
}

export const printedMath = (latex: string, display: boolean) => katex.renderToString(latex, { displayMode: display, throwOnError: false, strict: false });

/**
 * Opens the browser's print window for a page of its own, where it can be saved as a PDF. The desktop
 * app makes the PDF itself, and asks where to put it.
 */
export async function printDocument(title: string, body: string, setup: PageSetup): Promise<void> {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.name = "save-pdf"; // by which the desktop app and use-window-title.ts find it
  // Out of sight but laid out: a frame that isn't displayed prints an empty page.
  frame.style.cssText = "position:fixed;left:-10000px;top:0;width:794px;height:1123px;border:0;visibility:hidden";
  document.body.append(frame);
  const page = frame.contentWindow!;
  page.document.open();
  page.document.write(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${sharedRules()}\n${PRINTED}\n${pageRules(setup)}</style></head><body>${body}</body></html>`,
  );
  page.document.close();
  await Promise.all([...page.document.images].map((image) => image.decode().catch(() => undefined)));
  await page.document.fonts.ready;
  // Browsers name the PDF after the page that is open.
  const before = document.title;
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    if (document.title === title) document.title = before;
    setTimeout(() => frame.remove(), 1000);
  };
  page.addEventListener("afterprint", end);
  document.title = title;
  // The app says "afterprint" too, once the PDF is saved or that was called off.
  if (inDesktopApp()) return void window.open("about:blank", "save-pdf-now");
  page.focus();
  page.print();
  // Safari goes on at once, and may never say when it is done.
  setTimeout(end, 60_000);
}
