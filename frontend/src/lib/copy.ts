export interface Copied {
  text: string;
  html?: string;
}

/**
 * Copies what is still being made. The clipboard has to be asked for at the click itself, or Safari
 * refuses it, so it is given a promise. Rich text keeps italics, links and pictures in Word. LaTeX
 * and Markdown are copied without it, or an editor would take the rich form of them.
 */
export async function copyLater(making: Promise<Copied>, rich = true): Promise<void> {
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    const blob = (type: string, pick: (made: Copied) => string) => making.then((made) => new Blob([pick(made)], { type }));
    try {
      return await navigator.clipboard.write([
        new ClipboardItem({ "text/plain": blob("text/plain", ({ text }) => text), ...(rich ? { "text/html": blob("text/html", ({ text, html }) => html ?? asHtml(text)) } : {}) }),
      ]);
    } catch {
      // An older browser: copy it once it is made.
    }
  }
  const { text } = await making;
  await navigator.clipboard.writeText(text);
}

export const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const asHtml = (text: string) =>
  text
    .split(/\n{2,}/)
    .map((part) => `<p>${escapeHtml(part).replace(/\n/g, "<br>")}</p>`)
    .join("");

/** A paper's own words, marked as such: they must never read as the reader's. */
export const quoted = (quote: string) =>
  `“${quote.replace(/[\ufb00-\ufb06]/g, (ligature) => ligature.normalize("NFKC")).replace(/\s+/g, " ").trim().replace(/^[“"]+|[”"]+$/g, "")}”`;

export const captionOf = ({ label, caption }: { label: string; caption: string }): string =>
  caption.toLowerCase().startsWith(label.toLowerCase()) ? caption : [label, caption].filter(Boolean).join(": ");
