"use client";

import Link from "next/link";
import { useMemo } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";

import { markBareMath } from "@/lib/math-text";
import { usePaperTitles } from "@/lib/paper-titles";
import { linkTerms, TERM_SCHEME } from "@/lib/terms";
import type { Term } from "@/lib/api";
import { resolveWikiTarget, WIKI_SCHEME, wikilinksToMarkdown } from "@/lib/wikilinks";

const remarkPlugins = [remarkGfm, remarkMath];
const rehypePlugins = [rehypeKatex];

/** Links to papers by their id, in an answer about a list of papers or about the library. */
const PAPER_SCHEME = "paper:";
/** Links to the passages that an answer cites, by their number. */
const CITE_SCHEME = "cite:";
const KEPT = [WIKI_SCHEME, PAPER_SCHEME, CITE_SCHEME, TERM_SCHEME];

function urlTransform(url: string): string {
  return KEPT.some((scheme) => url.startsWith(scheme)) ? url : defaultUrlTransform(url);
}

/** Markdown with LaTeX math and [[links]] to other papers in the library. */
export function Markdown({
  text,
  className,
  renderPaper,
  renderCitation,
  renderQuote,
  terms,
  renderTerm,
}: {
  text: string;
  className?: string;
  /** Draws a link to a paper of the list the text is about, given its id and title. Without it,
   * the link opens the paper in the library. */
  renderPaper?: (id: string, title: React.ReactNode) => React.ReactNode;
  /** Draws a link to the nth passage the text cites. */
  renderCitation?: (index: number, label: React.ReactNode) => React.ReactNode;
  /** Draws a block quote, given its Markdown; null leaves it as it is. */
  renderQuote?: (markdown: string) => React.ReactNode;
  /** Terms that have an explanation. The first use of each is drawn by `renderTerm`. */
  terms?: Term[];
  renderTerm?: (index: number, words: React.ReactNode) => React.ReactNode;
}) {
  const papers = usePaperTitles();
  const plugins = useMemo(() => (terms?.length ? [...remarkPlugins, linkTerms(terms)] : remarkPlugins), [terms]);
  const source = wikilinksToMarkdown(markBareMath(text));
  return (
    <div className={`markdown ${className ?? ""}`}>
      <ReactMarkdown
        remarkPlugins={plugins}
        rehypePlugins={rehypePlugins}
        urlTransform={urlTransform}
        components={{
          blockquote({ node, children }) {
            const { start, end } = node?.position ?? {};
            const drawn = renderQuote?.(source.slice(start?.offset ?? 0, end?.offset ?? 0));
            return <>{drawn ?? <blockquote>{children}</blockquote>}</>;
          },
          a({ href, children }) {
            if (href?.startsWith(WIKI_SCHEME)) {
              const target = decodeURIComponent(href.slice(WIKI_SCHEME.length));
              const id = resolveWikiTarget(target, papers);
              return id ? (
                <Link className="wikiLink" href={`/papers/${id}`}>
                  {children}
                </Link>
              ) : (
                <span className="wikiLink missing" title={`No paper titled “${target}” in your library yet`}>
                  {children}
                </span>
              );
            }
            if (href?.startsWith(PAPER_SCHEME)) {
              const id = href.slice(PAPER_SCHEME.length);
              if (renderPaper) return <>{renderPaper(id, children)}</>;
              return papers.some((p) => p.id === id) ? <Link href={`/papers/${id}`}>{children}</Link> : <>{children}</>;
            }
            if (href?.startsWith(TERM_SCHEME)) {
              return <>{renderTerm?.(Number(href.slice(TERM_SCHEME.length)), children) ?? children}</>;
            }
            if (href?.startsWith(CITE_SCHEME)) {
              return <>{renderCitation?.(Number(href.slice(CITE_SCHEME.length)), children) ?? children}</>;
            }
            return (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            );
          },
        }}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
}
