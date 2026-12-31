"use client";

import type { Term } from "@/lib/api";
import { laterComponent } from "@/lib/later";

export interface MarkdownProps {
  text: string;
  className?: string;
  /** Draws a link to a paper of the list the text is about, given its id and title. Without it,
   * the link opens the paper in the library. */
  renderPaper?: (id: string, title: React.ReactNode) => React.ReactNode;
  /** Draws a link to a notebook, given its id and title. */
  renderNotebook?: (id: string, title: React.ReactNode) => React.ReactNode;
  /** Draws a link to the nth passage the text cites. */
  renderCitation?: (index: number, label: React.ReactNode) => React.ReactNode;
  /** Draws a block quote, given its Markdown; null leaves it as it is. */
  renderQuote?: (markdown: string) => React.ReactNode;
  /** Terms that have an explanation. The first use of each is drawn by `renderTerm`. */
  terms?: Term[];
  renderTerm?: (index: number, words: React.ReactNode) => React.ReactNode;
}

/** Markdown with LaTeX math and [[links]] to other papers in the library. What draws it is large,
 * so a page doesn't wait for it: the text keeps its place meanwhile. */
export const Markdown = laterComponent<MarkdownProps>(
  () => import("./markdown-body").then((code) => code.MarkdownBody),
  ({ text, className }, failed) => (
    <div className={`markdown ${className ?? ""}`} style={{ whiteSpace: "pre-wrap", visibility: failed ? undefined : "hidden" }}>
      {text}
    </div>
  ),
);
